# Working rules for AI agents

Repository: https://github.com/bitchtracker/KIT-TOOLBOX (branch `main`). License: MIT (see `LICENSE`).

1. **After finishing each task**, check the changes for secrets (`git diff`, `git status`), then commit them with a clear
   [Conventional Commits](https://www.conventionalcommits.org) message, for example `feat: ...`, `fix: ...`, `docs: ...`, `chore: ...`.
2. **Pushing is automatic.** The local hook `.git/hooks/post-commit` runs `git push` after every commit. Do not push by hand,
   and never force-push. (Hooks are not part of the repository: on a fresh clone, recreate it with the two lines
   `#!/bin/sh` and `git push` in `.git/hooks/post-commit`.)
3. **Never commit `.env` files, keys, tokens, certificates or other secrets.** Keep them out of the code and out of `.gitignore`d
   files' history. If something secret was staged, unstage it before committing.
4. **When adding a new dependency**, check that its license is compatible with the project's MIT license (permissive licenses
   such as MIT, Apache-2.0, BSD, ISC are fine; GPL/AGPL/LGPL or non-commercial licenses need the owner's decision first).
   If it is third-party content that needs attribution (for example CC BY), add it to the notices in `README.md`.

Local-only files (ignored by git, do not commit): planning briefs `PHASE*.md`, `PLAN.md`, `Phase*finished/`, the engine
binaries in `app/src-tauri/bin/`, build output and `node_modules`.
