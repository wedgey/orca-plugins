# Claude Machine Queue Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Zapewnić Claude Code na macOS jedną trwałą kolejkę ciężkiej pracy dla wszystkich projektów i worktree, początkowo z limitem jednej rodziny procesów.

**Architecture:** Jawny profil `claude-macos` kieruje lokalny runner zawsze do trwałego gate z krótkimi transakcjami chronionymi systemowym `lockf`. Broker i obecny panel odczytują ten stan i sterują nim; legacy SSH pozostaje. Hook przepisuje input bez zgody na wykonanie, a budżety runnerów ograniczają współbieżność wewnątrz runu.

**Tech Stack:** Istniejący TypeScript/Node.js 24, node:test, standardowe fs/child_process, `/usr/bin/lockf` macOS, istniejący bundler CLI i Orca Plugin API; bez nowych zależności runtime.

**Spec:** `docs/superpowers/specs/2026-12-12-claude-machine-queue.md`

## Global Constraints

- `machineSlots=1` jest wartością początkową.
- Nowa ścieżka jest jawnym profilem `claude-macos`.
- Nie uruchamiamy testów aplikacji; próba runtime Claude używa tymczasowych ustawień i bezpiecznej komendy kontrolnej.
- Nie zmieniamy `envMode` na loose.
- Nie budujemy nowego pluginu ani nowego panelu.
- Po weryfikacji zapisujemy zmiany na własnej gałęzi forka; nie publikujemy wydania ani katalogu pluginów.
- Repo eshop pozostaje bez zmian; wszystkie pliki implementacji należą do forka.
- Integrujemy trzy zadania w kolejności; niezależną klasyfikację i test hooka można przygotować podczas implementacji gate, z rozłączną odpowiedzialnością za pliki.

---

## Mapa plików i kontrakty

Wszystkie ścieżki poniżej dotyczą `plugins/command-queue/`, poza wskazanymi dokumentami. Zachowaj istniejące publiczne typy/statusy; nowe pola profilu są addytywne.

| Plik | Odpowiedzialność | Zadanie |
| --- | --- | --- |
| `src/core/machine-gate.ts` (nowy) | trwały stan, transakcja lockf, tickets, lease, limity, cancel/move | 1 |
| `src/core/process-family.ts` (nowy) | identity, PPID/PGID, liveness, sygnały całej rodziny | 1 |
| `src/core/runner.ts` | local profile routing, gate lifecycle, nesting, handshake | 1, 3 tylko budżet spawn |
| `src/core/types.ts`, `config.ts`, `paths.ts` | typ profilu, polityka, kanoniczna ścieżka | 1 |
| `src/core/local-queue.ts`, `broker.ts` | adapter status/stop/move, brak drugiego lokalnego przydziału | 1 |
| `src/cli/main.ts` | prywatny nadzorca/handshake w 1; hook/setup w 2 | 1, 2 rozłączne sekcje |
| `src/core/classify.ts`, `hooks.ts`, `worker/main.ts` | hook i klasyfikacja profilu | 2 |
| `src/core/run-budget.ts` (nowy) | budżet env, adaptery znanych argv | 3 |
| `test/machine-gate.test.ts`, `test/machine-runner.test.ts`, `test/process-family.test.ts` (nowe) | rdzeń i integracja procesowa | 1 |
| `test/claude-machine-hook.test.ts` (nowy), `test/classify.test.ts`, `test/hooks-ssh-worker.test.ts` | profil hooka, kompatybilność | 2 |
| `test/run-budget.test.ts` (nowy), `README.md`, `skill/command-queue/SKILL.md`, `examples/claude-macos-project.json` (nowy) | budżet i instrukcja podłączenia custom runnerów | 3 |
| `dist/cli.mjs` | wygenerowany bundle, przebudowany po każdym zadaniu | 1–3 |

Zadanie 1 definiuje następujące interfejsy (implementer może zachować dotychczasowe nazwy tam, gdzie już pasują, ale wszystkie call sites zmienia spójnie):

```ts
type ProcessIdentity = { pid: number; startedAt: string }
type MachinePolicy = { machineSlots: number; laneSlots: Record<string, number> }
type MachineTicket = {
  id: string; queue: string; priority: 'gate' | 'normal'; createdAt: number;
  owner: ProcessIdentity; cwd: string; command: string; requestedSlots?: number
}
type MachineLease = MachineTicket & {
  leaseId: string; slot: number; acquiredAt: number;
  child?: ProcessIdentity; pgid?: number; cancelRequested: boolean
}
type MachineState = { version: 1; tickets: MachineTicket[]; leases: MachineLease[] }
type MachineGate = {
  enqueue(ticket: MachineTicket): void;
  claim(ticketId: string): MachineLease | null;
  update(leaseId: string, patch: Partial<Pick<MachineLease, 'child' | 'pgid'>>): void;
  cancel(leaseId: string): boolean;
  release(leaseId: string, owner: ProcessIdentity): boolean;
  snapshot(): MachineState;
  move(ticketId: string, direction: 'top' | 'up' | 'down'): boolean;
  canInherit(leaseId: string, caller: ProcessIdentity): boolean;
}
function createMachineGate(options: {
  root: string; policy: () => MachinePolicy;
}): MachineGate
function readProcessIdentity(pid: number): ProcessIdentity | null
function familyIsLive(lease: MachineLease): boolean | 'unknown'
```

`null` identity nie jest potwierdzeniem śmierci bez rozróżnienia błędu inspekcji. Produkcyjny root pochodzi z globalnego HOME; testy jawnie podają root. Postęp i nested branch ownership dodaj do modelu lease zgodnie ze spec, bez zmiany istniejącego formatu panelu.

### Task 1: Trwały gate maszyny i lifecycle rodziny procesów

**Ownership:** Pliki zadania 1 z tabeli, wyłącznie runner/broker/config/lifecycle; bez przepisywania hooka i bez adapterów budżetu. Nie cofaj cudzych zmian.

**Consumes:** Istniejące `writeJsonAtomic`, `QueueConfig`, `runQueuedCommand`, status panelu i klient brokera.

**Produces:** `createMachineGate`, identity/family functions z kontraktu, konfiguracja profilu, runner odporny na awarie transportu oraz status/stop/move dla nowego gate. `runQueuedCommand` pozostaje publicznym entrypointem.

- [ ] **Step 1: Napisz testy ograniczeń transakcji i lockf przed implementacją.** Dodaj do `test/machine-gate.test.ts` testy z osobnymi procesami CLI (nie Promise.all wyłącznie w jednym procesie). Kluczowy test trwałości blokady deskryptora:

```ts
const fd = openSync(lockPath, 'a+')
try {
  assert.equal(spawnSync('/usr/bin/lockf', ['-s', '-t', '0', '3'], {
    stdio: ['ignore', 'ignore', 'pipe', fd],
  }).status, 0)
  const other = openSync(lockPath, 'a+')
  try {
    assert.equal(spawnSync('/usr/bin/lockf', ['-s', '-t', '0', '3'], {
      stdio: ['ignore', 'ignore', 'pipe', other],
    }).status, 75)
  } finally { closeSync(other) }
} finally { closeSync(fd) }
```

Plik lock po teście nadal istnieje. Osobny przypadek zabija właściciela fd przez SIGKILL i potwierdza, że kolejny proces uzyskuje mutex. Testy pomijają profil macOS na innych platformach z jawnym skip, zachowując legacy.

- [ ] **Step 2: Uruchom testy i potwierdź czerwony etap.** Z katalogu pluginu: `node --test --test-concurrency=1 test/machine-gate.test.ts`. Niepowodzenie nowego testu ma dotyczyć brakującego kontraktu, nie aplikacji/bazy.

- [ ] **Step 3: Zaimplementuj mały mutex i atomowy stan.** W `machine-gate.ts` stosuj:

```ts
const fd = openSync(lockFile, 'a+')
try {
  const locked = spawnSync('/usr/bin/lockf', ['-s', '-t', '0', '3'], {
    stdio: ['ignore', 'ignore', 'pipe', fd],
  })
  if (locked.status !== 0) return { busy: true }
  // Read validated state, inspect liveness, apply one operation, atomically persist.
  // The actual methods return the public MachineGate result after bounded retry.
} finally { closeSync(fd) }
```

Nie usuwaj lockFile. Krótkie bounded retry wykorzystuje istniejące sleep/backoff; po jego wyczerpaniu zwróć kontrolowany błąd bez spawnu. Claim liczy wszystkie żyjące leases globalnie oraz w lane. Limit bierze z policy, a klient stosuje `Math.min(policyLane, requestedSlots ?? policyLane)`. Policy machine limit nigdy nie bierze z klienta. Serializuj również move/cancel/release/reclaim. Porównuj lease ID i owner identity przy release, aby stary cleanup nie zwolnił następcy. Uszkodzony state kończy błąd zamiast pustej kolejki.

- [ ] **Step 4: Dodaj trwałe identity/PGID i handshake przed pracą.** Utwórz `process-family.ts`; macOS ps odczytuje PID, PPID, PGID i czas startu. Zweryfikuj PPID chain dla nested lease; sam env i samo istnienie dowolnego lease nie wystarcza. Dodaj do CLI prywatny tryb nadzorcy oczekującego na zgodę; runner zapisuje identity/PGID do lease przed wysłaniem zgody. Jeżeli wrapper zginie przed zgodą, nadzorca kończy bez uruchomienia komendy. Po zgodzie rodzina pozostaje widoczna po śmierci wrappera. Koniec bezpośredniego dziecka nie zwalnia lease, jeśli grupa nadal działa. TERM/KILL i cleanup obejmują całą grupę. Równoległe nested siblings serializuj gałęzią w tej samej transakcji; przodek aktualnej gałęzi dopuszcza głębszy nesting.

- [ ] **Step 5: Włącz profil w konfiguracji i runnerze.** Dodaj opcjonalne `profile: 'legacy' | 'claude-macos'`, `machineSlots` i przyszłą sekcję budżetu, normalizację oraz config CLI. Bez profilu legacy zachowuje baseline. W profilu laptopa lokalny runner omija wybór broker-vs-fallback i zawsze używa gate, także z `CI=1`. Nie ufaj `COMMAND_QUEUE_HOST_ID` jako możliwości wyboru legacy. Broker nie uzyskuje dodatkowego lease dla tego samego runu. Snapshot oraz panel stop/move mapują stan gate do obecnego `QueueGroupSnapshot`; dopisz delegację stop/move w brokerze, aby powrót HTTP nie wyłączał sterowania.

- [ ] **Step 6: Dodaj lekkie testy procesowe i sprawdź pełną macierz awarii.** W `test/machine-runner.test.ts` uruchamiaj bundle CLI z tymczasowym HOME i configiem profilu. Dziecko testowe wypisuje czas start/end albo plik ready i czeka na sygnał; nie wykonuje testów aplikacji. Zestaw przypadków i konkretne asercje:

| Przypadek | Asercja |
| --- | --- |
| cwd dwóch projektów i worktree, lanes tests/e2e | drugi start >= pierwszy end przy machine=1 |
| pierwszy broker offline, drugi online | oba korzystają z jednego gate, brak nakładania |
| heartbeat wyłączony, żywy proces | po TTL drugi nadal czeka |
| broker stop/start w czasie pierwszego runu | nowy status nadal pokazuje holder, drugi czeka |
| --slots=99 i env slots=99, lane=1 machine=1 | żaden drugi run nie zaczyna |
| machine=2, lane tests=1 | dwie różne lanes mogą działać, dwa tests nie |
| stary/obcy COMMAND_QUEUE_HELD | runner czeka jak niezależna rodzina |
| prawdziwy potomek, także inna lane | kończy bez deadlocku, nadal jeden root lease |
| dwa nested siblings i głębszy descendant | siblings bez nakładania, głębszy kończy |
| wrapper SIGKILL, żyjące wnuki | gate zajęty do końca grupy |
| stop/SIGTERM podczas pracy i oczekiwania | wszystkie dzieci kończą, ticket znika, slot wraca dopiero wtedy |
| opóźniony release starego lease | nowy lease nadal istnieje |

W testach timeout oznacza błędne zachowanie, a nie przyzwolenie na równoległy start. Sprzątanie w `finally` zabija wszystkie pomocnicze grupy i usuwa tylko katalog testu.

- [ ] **Step 7: Zbuduj bundle i wykonaj checkpoint.** `npm run build:cli`, oba typechecki, `node --test --test-concurrency=1 test/machine-gate.test.ts test/process-family.test.ts test/machine-runner.test.ts test/broker.test.ts test/local-queue.test.ts test/runner.test.ts`. Przejrzyj diff: brak zmiany panelu, remote feature i katalogu eshop. Nie commituj.

### Task 2: Globalny hook Claude i pełna klasyfikacja profilu

**Ownership:** `classify.ts`, `hooks.ts`, sekcje handleHook/setup w CLI, lokalny handler `agent.tool.before` w workerze i testy zadania 2. Konfigurację z zadania 1 rozszerzaj addytywnie. Nie cofaj cudzych zmian.

**Consumes:** Aktywny profil, trwały gate i existing `queuedForm`, `findUnqueuedHeavy`, `installHook`.

**Produces:** Lokalny i offline hook profilu o tej samej klasyfikacji, poprawny `updatedInput`, jawne setup profilu oraz klasyfikator obejmujący scoped/package-filter commands.

- [ ] **Step 1: Dodaj testy red dla payloadu Claude i klasyfikacji.** W `claude-machine-hook.test.ts` uruchom `dist/cli.mjs hook claude` przez spawnSync z JSON stdin i tymczasowym profilem. Dla poniższego inputu:

```ts
const input = {
  tool_name: 'Bash', cwd: projectDir,
  tool_input: { command: 'pnpm --filter @project/admin test', timeout: 120000,
    description: 'admin tests', run_in_background: true },
}
const output = JSON.parse(result.stdout).hookSpecificOutput
assert.equal(result.status, 0)
assert.equal(output.hookEventName, 'PreToolUse')
assert.equal('permissionDecision' in output, false)
assert.equal(output.updatedInput.timeout, 120000)
assert.equal(output.updatedInput.description, 'admin tests')
assert.equal(output.updatedInput.run_in_background, true)
assert.match(output.updatedInput.command, /command-queue.*run --queue=tests/)
```

Powtórz offline, z działającym brokerem i z pełną kolejką; wszystkie trzy mają rewrite bez allow. Ponownie podany wrapped command ma puste stdout/brak drugiego wrappera. Instalacja/remove zachowuje permissions, unrelated hook group i obce hook entries w tym samym group; ponowna instalacja jest idempotentna.

- [ ] **Step 2: Uruchom czerwony test i dodaj tryb klasyfikacji profilu.** Nie zmieniaj globalnie domyślnej semantyki scoped testów legacy. Rozszerz funkcje klasyfikacji o opcjonalne policy/options przekazywane w profilu. Package flag tokenizer konsumuje `--filter x`, `--filter=x`, `-F x`, npm workspace, `-C/--dir`, zanim szuka run/exec/tool. Scoped źródło nie zwalnia już testu profilu. Dodaj lint i znane Node entrypoints do jawnego profilu, `node ace test` oraz filtered turbo. Zachowaj watch/help/list wyjątki.

Test tabelaryczny w profilu powinien obejmować wszystkie komendy wymienione w sekcji Hook spec oraz pozytywny lekki `node scripts/unrelated.mjs`, `git status`, `vitest list`, `pnpm test --help`. Stare testy legacy zachowują dotychczasowe wyniki.

- [ ] **Step 3: Zaimplementuj poprawne rewrite Claude w CLI.** Dla profilu lokalnego klasyfikuj bez uzależnienia od brokera. Przy ciężkim poleceniu emituj:

```ts
process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    updatedInput: { ...input.tool_input, command: wrappedCommand },
  },
}) + '\n')
```

Nie dodawaj `permissionDecision`, również w ścieżce online. Pełna kolejka nie zmienia decyzji rewrite: runner odpowiada za oczekiwanie. Malformed wrapper nadal kończy czytelną odmową. Codex/Antigravity i legacy zachowują istniejące kontrakty. Hook nie uruchamia komendy.

- [ ] **Step 4: Połącz lokalny hook Orca i setup z profilem.** Handler `agent.tool.before` używa tej samej lokalnej klasyfikacji profilu także bez brokera i przekazuje zmodyfikowany event do `next`. Nie zatwierdza toola. Jawny setup zapisuje profil `claude-macos`, początkowy machine limit i instaluje tylko żądany hook Claude przy użyciu istniejącego launchera/backup. Inne hooki/uprawnienia i symlinki są zachowane. Nie instaluj realnego hooka użytkownika w ramach testów.

- [ ] **Step 5: Wykonaj checkpoint hooków i kompatybilności.** `npm run build:cli`, oba typechecki, `node --test --test-concurrency=1 test/claude-machine-hook.test.ts test/classify.test.ts test/hooks-ssh-worker.test.ts test/runner.test.ts test/worker.test.ts`. Upewnij się, że nowy test nie interpretuje payload testu jako dowodu rzeczywistej sesji Claude. Nie commituj.

### Task 3: Budżety runnerów, custom mapping API i instrukcja użytkownika

**Ownership:** Nowy `run-budget.ts`, testy budżetu, miejsce budowania env/argv w runnerze, przykładowy profil projektu, README i skill pluginu. Nie zmieniaj eshop ani ustawień użytkownika. Nie cofaj cudzych zmian.

**Consumes:** Profil/policy z zadania 1 i klasyfikacja/normalizacja z zadania 2.

**Produces:** `applyRunBudget(command: string[], env: NodeJS.ProcessEnv, budget: { workers: number; turboConcurrency: number; apiShards: number }): { command: string[]; env: NodeJS.ProcessEnv }`, użyte przed spawn root i nested run. Dokumentacja opisuje dokładne granice env i custom adapterów.

- [ ] **Step 1: Napisz testy red czystego adaptera i obserwacji env.** Minimalne przypadki:

```ts
const budget = { workers: 2, turboConcurrency: 2, apiShards: 2 }
const result = applyRunBudget(['vitest', 'run', 'src/a.test.ts', '--maxWorkers=20'], {}, budget)
assert.deepEqual(result.command, ['vitest', 'run', 'src/a.test.ts', '--maxWorkers=2'])
assert.equal(result.env.VITEST_MAX_WORKERS, '2')
assert.equal(result.env.TURBO_CONCURRENCY, '2')
assert.equal(result.env.COMMAND_QUEUE_API_SHARDS, '2')
assert.equal(applyRunBudget(['vitest', 'run'], { VITEST_MAX_WORKERS: '1' }, budget)
  .env.VITEST_MAX_WORKERS, '1')
```

Dodaj osobno space/equal flag syntax, brak flagi, limit już mniejszy, package exec wrappers, `node --test`, Jest, Playwright, Turbo `--parallel`, ścieżki z odstępem i nietknięte argv nieznanego narzędzia. Prawdziwy krótki `node -e` zapisujący process.env potwierdza env widziane przez potomka root/nested.

- [ ] **Step 2: Zaimplementuj env i adaptery bez interpretacji arbitralnego shell/JS.** Początkowe liczby pochodzą z config policy. Mniejsze liczby klienta zostają; większe/niewłaściwe wartości są zastąpione budżetem. Obsługuj dokładnie znane argv oraz wrappery package managerów. Przy rozpoznanym shellu nie wstawiaj flag do końca dowolnego stringa; użyj istniejącego parsera wyłącznie dla bezpiecznie rozpoznanego head albo pozostaw współpracujące env i udokumentuj granicę. Turbo `--parallel` nie może niwelować adaptera. Hook-queued `bash -c` dziedziczy env budżetu, nawet gdy złożony skrypt nie nadaje się do rewrite argv.

Źródła zweryfikowane Context7 2026-12-12: Vitest `--maxWorkers` i `VITEST_MAX_WORKERS`; Turbo `--concurrency`, `TURBO_CONCURRENCY` oraz ignorowanie concurrency przez `--parallel`. Do wariantów dodatkowych runnerów przed użyciem API wykonaj wymagane repo lookup dokumentacji. Nie dodawaj fikcyjnych env, które te narzędzia ignorują.

- [ ] **Step 3: Dodaj konkretną integrację custom Node/API w przykładzie, bez zmiany aplikacji.** Przykład reguł obejmuje:

```json
{
  "heavy": {
    "tests": [
      "node scripts/verify.mjs", "node scripts/api-test-parallel.mjs",
      "node ace test", "pnpm lint"
    ]
  }
}
```

W README pokaż wymagany adapter entrypointu custom runnera, zamiast twierdzić, że istniejący runner czyta env:

```js
const shards = Math.max(1, Number.parseInt(process.env.COMMAND_QUEUE_API_SHARDS || '2', 10))
// Existing runner accepts this argv; integrate in the caller's entrypoint.
const command = ['node', 'scripts/api-test-parallel.mjs', '--shards', String(shards)]
```

Jeżeli implementacja oferuje profilowy adapter argv, ogranicz dopasowanie do jawnie zadeklarowanego `scripts/api-test-parallel.mjs` i mapuj na `--shards=2`/`--shards 2`, zachowując resztę argv. Testuj go na fixture skrypcie wypisującym argv, bez uruchamiania shardów/bazy. Verify sam w sobie nie podłącza adapterów wszystkich potomków; README podaje tę granicę.

- [ ] **Step 4: Opisz strict env Turbo i wdrożenie.** Zamieść przykład do świadomego zastosowania w docelowym repo:

```json
{
  "globalPassThroughEnv": [
    "COMMAND_QUEUE_HELD", "COMMAND_QUEUE_MAX_WORKERS",
    "COMMAND_QUEUE_TURBO_CONCURRENCY", "COMMAND_QUEUE_API_SHARDS",
    "VITEST_MAX_WORKERS", "TURBO_CONCURRENCY"
  ]
}
```

Dostosuj listę do faktycznych env lease użytych w zadaniu 1. Nie zmieniaj envMode. Wyjaśnij kolejność setup → inspect/doctor → test offline/online → opcjonalna realna próba hooka. Podaj uninstall/restore z backup bez usuwania cudzych hooków. Zaktualizuj skill pluginu, żeby nie sugerował `COMMAND_QUEUE_HOOKS=off` jako standardowej odpowiedzi dla profilu laptopa. Wymień wspierane Claude/macOS oraz granicę daemonów, CPU/RAM i custom runnerów.

- [ ] **Step 5: Wykonaj końcową weryfikację lokalną.** Z root forka, Node 24 w PATH:

```sh
npm run check
```

Z katalogu pluginu, sekwencyjnie:

```sh
node --test --test-concurrency=1 "test/**/*.test.ts"
npm run typecheck
npm run typecheck:plugin
npm run build:cli
```

Następnie z root `orca plugin check plugins/command-queue` z izolowanymi COMMAND_QUEUE_HOME/DIR i dostępem do lokalnego socketu. Nie odpalaj `pnpm verify`, baz danych ani testów eshop. Nie dodawaj lint zależności: repo nie posiada skryptu lint. Jeżeli test uninstall-all nadal odtwarza root, porównaj z opisanym baseline i raportuj oddzielnie; jeśli nowa zmiana zwiększy liczbę awarii, napraw jej przyczynę. Sprawdź `git diff --check`, bundle w diff i brak zmian w catalog/version bez release. Nie commituj.

## Handoff i self-review

Zadanie 1 pokrywa durable authority, oba limity, awarie, PID/PGID, nesting, panel controls i legacy; zadanie 2 pokrywa hook, permissions oraz klasyfikację; zadanie 3 pokrywa budżety, custom API/Turbo i pełną weryfikację. Nie ma planowanego włączenia realnego hooka ani automatycznego pominięcia uprawnień. Raport implementacji musi podać wykonane testy, istniejącą awarię baseline oraz niewykonaną próbę w żywej sesji Claude, jeśli nie została osobno przeprowadzona.
