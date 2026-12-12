# Claude Code: trwała kolejka jednej maszyny

Data: 2026-12-12. Repo: `kamilklasa/orca-plugins`, branch `feat/claude-machine-queue`. Zakres: rozwinięcie `plugins/command-queue`, bez zmian w aplikacji eshop.

## Cel i zakres

Na jednym Macu ciężkie polecenia uruchamiane przez Claude Code we wszystkich projektach i worktree korzystają ze wspólnego limitu; początkowy limit maszyny wynosi **1**. Zachowujemy obecny panel, priorytety, kolejność, stop, progres oraz dotychczasowe funkcje SSH i legacy brokera. Nie budujemy nowego pluginu ani nowego panelu.

Nowa ścieżka jest jawnym profilem `claude-macos`. Polecenie konfiguracji laptopa wybiera ten profil domyślnie, lecz samo uruchomienie starej konfiguracji nie zmienia semantyki legacy/SSH. Globalne hooki instalujemy dopiero podczas jawnej konfiguracji użytkownika, z kopią zapasową i zachowaniem cudzych wpisów. Nie uruchamiamy testów aplikacji. Dopuszczona jest krótka próba rzeczywistego Claude Code z tymczasowym hookiem i bezpieczną komendą kontrolną, bez zmiany globalnych ustawień.

## Jeden autorytet przydziałów

W profilu `claude-macos` lokalny runner **zawsze** korzysta z tego samego trwałego gate, bez względu na dostępność brokera. Broker jest widokiem i transportem sterowania; nie przydziela drugiego budżetu lokalnym runom profilu. Legacy remote zachowuje dotychczasową ścieżkę. Wybór ścieżki wynika z zainstalowanego profilu, a nie z deklarowanego przez klienta `hostId`.

Gate ma jeden katalog globalny na użytkownika/maszynę, niezależny od cwd, `.git`, worktree i nazwy lane. Katalogu gate nie wybieramy z projektu ani z `COMMAND_QUEUE_DIR`; ten ostatni pozostaje ustawieniem legacy. Testy izolują globalny katalog przez tymczasowy HOME lub jawne wstrzyknięcie ścieżki do funkcji rdzenia.

Stan JSON zawiera wersję, tickets, leases, identyfikatory procesów, lane i sterowanie. Claim, update, cancel, move, release i reclaim odbywają się w krótkiej transakcji pod systemową blokadą pliku. Zapis to istniejące `writeJsonAtomic`, a błędy odczytu/zapisu kończą próbę bez uruchomienia ciężkiego dziecka. Nie ma sieci ani oczekiwania na zadanie wewnątrz transakcji.

Na macOS wykorzystujemy `/usr/bin/lockf` w trybie odziedziczonego deskryptora: rodzic otwiera plik `a+`, przekazuje fd jako deskryptor 3 do `lockf -s -t 0 3`, utrzymuje własny fd przez transakcję i zamyka go w `finally`. Eksperyment na maszynie użytkownika potwierdził, że po wyjściu pomocnika blokada trwa do zamknięcia fd rodzica; niezależny deskryptor dostaje kod 75. Pliku blokady nie usuwamy. To eliminuje wyścig usuwania katalogu należącego już do następcy i samoczynnie zwalnia mutex po śmierci procesu. Brak `lockf` w profilu macOS jest czytelnym błędem, bez przejścia na niespójny fallback.

Transakcja przydziela równocześnie miejsce maszyny i lane. Liczba aktywnych rodzin musi być mniejsza od `machineSlots`, a liczba rodzin w lane mniejsza od limitu lane. `machineSlots=1` jest wartością początkową. Klient `--slots`, zmienne `COMMAND_QUEUE_SLOTS_*`, pole `slots` HTTP ani konfiguracja projektu nie podnoszą limitu operatora; żądanie klienta może go jedynie obniżyć. Zmiana limitu przez operatora nie przerywa już działających rodzin, ale blokuje nowe przydziały do osiągnięcia nowego limitu.

Tickets zachowują `gate` przed `normal`, FIFO wewnątrz poziomu oraz ręczne move. Ticket chwilowo niekwalifikujący się przez zajęty lane nie blokuje wolnej innej lane, o ile istnieje budżet maszyny. Znikający broker, ponowienie żądania i restart nie duplikują ticketu ani lease.

## Procesy, awarie, nesting

Lease posiada losowy identyfikator oraz tożsamość właściciela, nadzorcy/dziecka i grupy procesów. Tożsamość obejmuje PID i czas rozpoczęcia; na macOS obecne `processStartTime()` zwraca null i wymaga uzupełnienia albo osobnej funkcji dla nowego gate. Błąd inspekcji procesów oznacza stan niepewny i zachowanie rezerwacji. PID ponownie użyty przez inny proces nie uprawnia do dziedziczenia ani zabicia procesu.

Heartbeat aktualizuje tylko widok/progres. Jego brak, odpowiedź unknown lease i restart brokera nie zwalniają miejsca. Reclaim wymaga potwierdzenia zakończenia właściciela i rzeczywistej rodziny pracy. Sam `exit` bezpośredniego shella nie wystarcza, jeśli pozostały dzieci. Runner uruchamia pracę w osobnej grupie POSIX; zapisuje jej identyfikację przed dopuszczeniem właściwej pracy. Mały nadzorca/handshake może zapewnić kolejność: spawn nadzorcy oczekującego → trwały zapis identity/PGID → zgoda na spawn komendy. Śmierć wrappera przed zgodą nie uruchamia komendy, a po zgodzie pozostawia trwały ślad żyjącej grupy.

Stop i sygnały zatrzymują całą grupę: TERM, okres łaski, ponowny odczyt, KILL, potwierdzenie zakończenia. Gate pozostaje zajęty przez żyjące potomki. Nie opieramy stop wyłącznie na pojedynczym spisie dzieci. Zakres obejmuje zwykłe procesy test/build i ich dzieci; daemon świadomie odłączający się do innej sesji wymaga osobnej integracji i nie może być reklamowany jako obsługiwany.

`COMMAND_QUEUE_HELD` jest wskazówką zawierającą lease ID, nigdy samodzielnym dowodem. Runner sprawdza istniejący lease oraz rzeczywisty łańcuch PPID i tożsamości procesów. Rzeczywisty potomek dziedziczy rezerwację, także przy innej nazwie lane, bez czekania na własnego rodzica. Równoległe zagnieżdżone rodzeństwo używa jednej gałęzi wykonawczej w rodzinie; głębszy potomek może dziedziczyć gałąź trzymaną przez swojego przodka. Obce/stare/skopiowane env nie omija kolejki. `CI` w profilu laptopa nie omija gate. Jawny operator może wyłączyć hook, ale agent nie dostaje standardowej podpowiedzi obejścia.

## Hook i klasyfikacja

Claude `PreToolUse` dla Bash zwraca JSON `hookSpecificOutput` z `hookEventName: "PreToolUse"` i `updatedInput`, które kopiuje całe `tool_input` i zmienia wyłącznie command. Nie emituje `permissionDecision`, `allow`, zgody globalnej ani zmian uprawnień użytkownika. Dokumentacja Claude potwierdza normalną ocenę uprawnień po takim przepisaniu: https://code.claude.com/docs/en/hooks oraz https://code.claude.com/docs/en/agent-sdk/hooks (Context7, 2026-12-12).

CLI hook działa offline tak samo. Pełna kolejka prowadzi do przepisania na runner, który czeka, a nie do nakazu ręcznego restartu w background. Istniejące zasady jawnie zakazujące foreground wait loops pozostają. Już poprawnie opakowana komenda nie jest opakowywana ponownie. Lokalny handler Orca i CLI hook korzystają z tych samych zasad profilu; ścieżka legacy zachowuje swoje dotychczasowe odpowiedzi.

Profil obejmuje także filtrowane/punktowe testy, package filters i pliki: `pnpm --filter @project/admin test`, `pnpm --filter @project/admin exec vitest run`, `pnpm exec vitest related --run src/a.ts`, `pnpm exec turbo run typecheck --filter=@project/admin`, `node --test file.test.ts`, `node ace test`, `pnpm lint`, typecheck/build/verify oraz `node scripts/verify.mjs all` i `node scripts/api-test-parallel.mjs`. Jawny profil projektu rozpoznaje niestandardowe skrypty Node. Nie traktujemy dowolnego `node something.mjs` jako ciężkiego i nie parsujemy dowolnego JavaScript jako kompletnej ochrony. Help/version/list/collect-only pozostają lekkie; trwałe watch/dev nie zajmują gate bez końca.

## Budżet wewnątrz runu

Początkowy profil laptopa: `workers=2`, `turboConcurrency=2`, `apiShards=2`. Runner eksportuje `COMMAND_QUEUE_MAX_WORKERS=2`, `COMMAND_QUEUE_TURBO_CONCURRENCY=2`, `COMMAND_QUEUE_API_SHARDS=2`, a także `VITEST_MAX_WORKERS=2` i `TURBO_CONCURRENCY=2`. Mniejszy jawny limit zostaje zachowany. Dla rozpoznanych bezpośrednich wywołań adaptery ograniczają argv: Vitest/Jest `--maxWorkers`, Turbo `--concurrency`, Node test `--test-concurrency`, Playwright `--workers`. Flagi większe niż budżet są obniżane; argumenty celu i kod wyjścia pozostają. Turbo `--parallel` wymaga usunięcia/odrzucenia w ścieżce adaptera, ponieważ ignoruje concurrency.

To budżet współpracujących runnerów, nie systemowy limit CPU/RAM. Biblioteka nie zakłada, że dowolny skrypt respektuje nowe env. Obecny runner API eshop nie czyta env budżetu: jego konkretną integracją jest mapowanie `COMMAND_QUEUE_API_SHARDS` na istniejący argument `--shards`. Plugin dostarcza jawny przykład konfiguracji/adaptacji tego entrypointu, bez edycji eshop i bez zmiany kodów wyjścia/proof markerów verify.

Turbo eshop działa w strict env mode. Dokumentacja integracji musi podać przykład `globalPassThroughEnv` dla VITEST i zmiennych lease/budżetu. Nie zmieniamy `envMode` na loose. Skrypt verify uruchamiający wewnętrzne polecenia poza punktem adaptera wymaga tego udokumentowanego podłączenia; samo kolejkowanie nie obiecuje ograniczenia jego wszystkich potomków.

## Weryfikacja i granice odbioru

Testy pluginu wykorzystują tymczasowe katalogi, lokalne HTTP i krótkie procesy pomocnicze. Obowiązkowo: różne lanes/projekty/worktree; offline równolegle z brokerem; zatrzymany heartbeat przy żywym holderze; restart brokera; podnoszenie --slots/env/HTTP; rzeczywisty nested potomek i obcy env; rodzeństwo; SIGTERM/SIGKILL wrappera z żyjącymi dziećmi; stop z panelu; filtrowane komendy; pola hooka i brak allow; budżety argv/env; jawny custom mapping API.

Zakończenie wymaga typecheck obu konfiguracji, przebudowania i sprawdzenia `dist/cli.mjs`, sekwencyjnych testów pluginu, `npm run check` oraz `orca plugin check plugins/command-queue`. Repo nie ma skryptu lint; nie dopisujemy narzędzia wyłącznie dla tej zmiany. Scenariusze panelu potrzebują działającego lokalnego socketu i izolowanych `COMMAND_QUEUE_HOME`/`COMMAND_QUEUE_DIR`. Baseline: typecheck/build przechodzą; 28/29 testów przechodzi, istniejący drugi test uninstall-all odtwarza usunięty root (linia 104). Tego wyniku nie nazywamy nową regresją bez porównania baseline.

Instalacja realnego hooka i próba w aktywnym Claude są osobnym, jawnym krokiem konfiguracji. Testy payloadów nie dowodzą integracji konkretnego buildu runtime; raport końcowy rozróżnia wykonane testy od tej próby.
