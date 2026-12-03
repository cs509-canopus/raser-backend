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

## Deploy API

The **Deploy API** script (`deploy-api.yml`) deploys the `ApiStack` for the `staging` or
`production` environments whenever there is a new commit on `staging` or `main`. It can
also be triggered manually from the GitHub "Actions" page. It has two jobs: `checks` and
`deploy`.

The `checks` job simply runs the *PR checks* script to make sure all the code meets
standards before deploying.

The `deploy` job:
- Sets up AWS credentials (a necessary prerequisite)
- Runs `cdk deploy` on the stack corresponding to the branch (`staging` to staging, `main`
  to production)

In order to support these scripts, the following changes were made outside the code (on 
AWS and in the GitHub repository):
- AWS: created an IAM role and inline policy that grants the GitHub runner permission 
  to deploy to staging and production. See IAM > Roles > [GitHubActionRole](https://us-east-1.console.aws.amazon.com/iam/home?region=us-east-1#/roles/details/GitHubActionRole)
- GitHub: 
    - Created an environment variable `AWS_DEPLOY_ROLE_ARN` to store the IAM role ARN. See 
      Repo Settings > Secrets and Variables > Actions > Variables. 
    - Created staging and production environments. See Repo Settings > Environments.

## Delete old branches

The **Delete old branches** script (`delete-old-branches.yml`) deletes all development
branches that have been inactive for over 2 weeks and have been merged or closed already.
This script runs every day at 9am EST, and it can also be manually triggered from the
GitHub "Actions" page. It has a single job `delete` which is a shell script that deletes
inactive branches (satisfying the deletion criteria) using the `gh` CLI.

This script also has a dry run mode, which can be triggered from the GitHub "Actions"
page, which will branches to-be-deleted without actually deleting anything.

