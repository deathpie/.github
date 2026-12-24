# Exceptions

Rules from [`standards/core.md`](../standards/core.md) and
[`standards/owner.md`](../standards/owner.md) that this repository cannot meet, with the reason
and the date to revisit.

| Rule | Reason                                                                                                                                                                                                              | Revisit    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| C7.5 | `install`, `typecheck` and `hooks` have nothing to run: there is no dependency manifest, and the repository holds standards and audit scripts. `fmt`, `fmt-check`, `lint`, `test`, `check` and `agent-files` exist. | 2027-02-23 |
