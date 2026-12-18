# Code Style, Rules and Tests

- CS1. funcs < 45 lines: extract logical chunks to new tiny funcs if existing funcs cant be reused
- CS2. no nested util funcs.
- CS3. no one-off literal args. create a type/interface instead.
- CS4. use `async / await`. no `.then()`. avoid `.catch()/.finally()`
- CS5. no `Promise.withResolvers`.
- CS6. no backwards-compatibility code/shims unless asked. delete on sight.
- CS7: no code comments to explain what is clearly read from code.
- CS8: no long code comments
- CS9: no microcopy. delete on sight.
- CS10: no ternaries deeper than 1 level

- CG1-good: substantial behavior with a small interface.
- CG2-good: planning data structures and types first. wrong shapes = future complexity.
- CG3-bad: defining or reshaping data for guarding against an edge case.
- CG3-good: defining / reshaping to eliminate the edge case.
- CG4-bad: dead code / configs / flags / extensions. delete on sight.
- CG5-bad: abstractions for a small demand

- CT1. test what the user observes, not the code behind the observation.
- CT2. no unit-tests if an E2E-test can provide same proofs (indirectly or directly).
- CT3. no duplicative / tautological test cases "just to be sure".
- CT4: failing test written first

# Before Handoff

1. lint
   - fix any issues
2. fmt
3. drift-check relevant /docs
   - fix any drifts
4. tests: targeted files only, rarely full suite

# Good Code - Bad Code, Reference 1:

```ts
// BAD: speculative abstraction
interface IUserRepository {
  get(id: string): Promise<User>;
}

class UserRepository implements IUserRepository {
  /* ... */
}

class UserService {
  constructor(
    private repo: IUserRepository,
    private opts: UserServiceOptions = {},
  ) {}

  async getUser(id: string, options?: Partial<UserServiceOptions>) {
    /* ... */
    return repo.get(id);
  }
}

// GOOD: does what we need, easy to expand or get rid of later on.
async function getUser(id: string) {
  return db.users.find(id);
}
```

# Good Code - Bad Code, Reference 2:

```ts
// BAD: overengineered, unrequested robustness
async function loadConfig(path = DEFAULT_PATH, retries = 3): Promise<Config> {
  for (let i = 0; i < retries; i++) {
    try {
      logger.debug(`loading config, attempt ${i + 1}`);
      return validateConfig(JSON.parse(await fs.readFile(path, "utf8")));
    } catch (err) {
      logger.warn("config load failed", err);
      if (i === retries - 1) return FALLBACK_CONFIG;
    }
  }
  return FALLBACK_CONFIG; // unreachable. no code should exists for"just in case"
}

// GOOD: does what's needed or fails loudly.
async function loadConfig(path = defaults.CONFIG_PATH) {
  const config = JSON.parse(await fs.readFile(path, "utf8"));
  return validateConfig(config);
}
```
