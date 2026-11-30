# GitHub Scripts

GitHub scripts are scripts that automatically run when certain events occur on the
repository, mostly related to pull requests being opened/updated. All scripts are located
under the `.github` directory, and can also be viewed from the "Actions" tab on GitHub.

## PR checks

The **PR checks** script (`pr-checks.yml`) runs a series of tests whenever there a pull
request into `main` or `staging` is created, updated (pushed to), or reopened. It also
runs on branches that are part of stacks that end in `main` or `staging`. It has 3
jobs, `stack`, `static` and `test`.

The `stack` job simply checks if the current branch is being merged into `main` or
`staging` or that it is part of a stack that ends in `main` or `staging`.

The `static` job:
- Runs the type checker (`npm run build`)
- Runs the linter (`npm run lint:check`)
- Runs the formatter (`npm run format:check`)

The `test` job:
- Runs all tests (`npm run test`)

If there are any failures on any of the commands, then the workflows fails and the user
is discouraged from merging the branch. This script does not change any code, it just
checks it, so if there are errors, you need to fix them yourself and push to the branch
again.

