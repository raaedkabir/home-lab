# AGENTS.md

Configuration for the TrueNAS home lab.

## Layout

- Repo root: AWS CDK app written in TypeScript. `bin/home-lab.ts` is the entry point, and `lib/nas-dns-stack.ts` defines `NasDnsStack`. `NasDnsStack` owns the `nas.raaedkabir.com` hosted zone, its delegation record in `raaedkabir.com`, its SES identity, and the IAM users for the dynamic DNS updater and for the DNS challenges of Nginx Proxy Manager. It also owns the `home-lab` AWS Budget, which filters on the cost allocation tag of the app, and the `budgets-home-lab-cost` IAM user that reads it. It also owns the `home-lab` IAM group, which has each IAM user of the home lab and no policies. The SES console made the SMTP users `ses-truenas`, `ses-pangolin`, and `ses-addy`, so the stack adds them to the group by name. `lib/pangolin-vps-stack.ts` defines `PangolinVpsStack`. It owns the `homelab.raaedkabir.com` hosted zone, its delegation record in `raaedkabir.com`, and the SES identity that Pangolin sends email from. Pangolin's SMTP user, `ses-pangolin`, comes from the SES console. The stack only checks that it exists. `lib/addy-stack.ts` defines `AddyStack`. It owns the SES identity of `mask.raaedkabir.com`, and its MX, DKIM, SPF, and DMARC records in the `raaedkabir.com` zone. `lib/dns-names.ts` has the name helpers that the stacks use. The app has three stacks, so name the stack in `npx cdk deploy`.
- `stacks/<name>/`: one folder per Docker Compose stack, with `compose.yaml`, `.env.example`, and the files that the stack builds.
- `stacks/route53-ddns/`: Python updater that keeps the `nas.raaedkabir.com` A record on the public IP. Manage its Python dependencies with uv (`pyproject.toml`, `uv.lock`). `.github/workflows/route53-ddns.yml` tests it and pushes its image to GHCR (`ghcr.io/raaedkabir/route53-ddns`).
- `stacks/budgets-home-lab-cost/`: Python service that serves the spend of the `home-lab` budget as JSON to a REST sensor in Home Assistant. Manage its Python dependencies with uv. `.github/workflows/budgets-home-lab-cost.yml` tests it and pushes its image to GHCR (`ghcr.io/raaedkabir/budgets-home-lab-cost`).
- `stacks/addy/`: addy.io email masks. This stack runs on the Pangolin VPS, not on the NAS. `ANONADDY_DOMAIN` and `ANONADDY_HOSTNAME` in its `compose.yaml` must match `addySettings` in `lib/settings.ts`.
- `pangolin-vps/`: setup of the VPS that runs Pangolin (`README.md`, `bootstrap.sh`). Keep `bootstrap.sh` to the package updates, the ufw rules, and the installer download. `.gitignore` keeps the SSH key pair (`pangolin-vps-key*`) out of git.

## AWS CDK environment (shared with other projects)

- Region `ca-central-1`. Take the account from `process.env.CDK_DEFAULT_ACCOUNT`, so that the account ID stays out of this public repo. The CLI sets it from the AWS credentials, so check them with `aws sts get-caller-identity` before a deploy. Keep `env` with the other stack settings in `lib/settings.ts`, which `bin/home-lab.ts` and the tests import.
- The environment is already bootstrapped (`CDKToolkit`, qualifier `hnb659fds`). Don't re-bootstrap unless the CLI asks for a newer bootstrap version.
- Shared resources, don't modify them outside your own stack:
  - The default VPC (public subnets only)
  - Route 53 zone `raaedkabir.com` (its ID is `parentZone.hostedZoneId` in `lib/settings.ts`). `NasDnsStack` owns the `nas` delegation, `PangolinVpsStack` owns the `homelab` delegation, and `AddyStack` owns the records of `mask`.
  - CDK asset bucket `cdk-hnb659fds-assets-<account>-ca-central-1`. `cdk gc` cleans the whole bucket, not just one project's files.
- Name each IAM user for a client `<aws-service>-<client>`, for example `route53-ddns`, `route53-nginx-proxy-manager`, `ses-pangolin`, `ses-addy`, and `ses-truenas`. Add each new IAM user of the home lab to the `home-lab` group in `NasDnsStack`. Don't give the group policies.
- Other projects deploy stacks to the same account and region. Give any new stack a name that `aws cloudformation list-stacks` does not show.

## Toolchain

- Install with `npm ci`. The CLI must be at least as new as `aws-cdk-lib`.
- After you upgrade `aws-cdk-lib`, turn on the new recommended feature flags:
  `npx cdk flags --unstable=flags --set --unconfigured --recommended --yes`
  This command runs the app, so the app must compile first. It removes the final newline from `cdk.json`, so restore it. `cdk.json` already sets `"@aws-cdk/core:defaultCrossStackReferences": "weak"`, which the CLI cannot set (it sets only true/false flags).
- With `@aws-cdk/core:validateAgainstDefaultRules` on, validation findings stop synth. Acknowledge intentional ones with `cdk.Validations.of(scope).acknowledge({ id, reason })`.
- CLI telemetry is on by default from version 2.1100.0. Run your own CDK commands with `CDK_DISABLE_CLI_TELEMETRY=true`, and ask before running `npx cdk cli-telemetry --disable`.
- `.gitignore` excludes `cdk.context.json`, because its lookup keys contain the account ID.
- A pre-commit hook checks each commit against `.editorconfig`. Install it once per clone: `uv tool install pre-commit`, then `pre-commit install`.

## Read the construct library docs before writing code

AWS CDK service documentation ships inside the aws-cdk-lib package. After you
install dependencies with `npm ci` (so `node_modules/aws-cdk-lib` exists)
and before you write your CDK constructs, find the service READMEs once:

```
find node_modules/aws-cdk-lib -name README.md
```

For each AWS service you use in this app, read that service's module README (for
example, `node_modules/aws-cdk-lib/aws-s3/README.md`) first and follow its
documented construct usage and patterns. Not every service has a README; a
missing one is not an error.

Before reading a service README, list its section headings with
`grep -n '^#' node_modules/aws-cdk-lib/<module>/README.md`, then read only the
sections for the constructs you use, for example with
`sed -n '<start>,<end>p' node_modules/aws-cdk-lib/<module>/README.md`. Do not
read a whole README into context or re-read a section you have already read.

## Tests

- In unit tests, use the dummy account `123456789012`, so that the template does not depend on the AWS credentials.
- Add a test only for a problem that `npx cdk deploy` doesn't catch and that would break the deployed app. Test how resources connect, or a property of the template. Don't repeat config values in tests. Check each test both ways: it fails on a broken template and still passes after a legitimate config change.

## Check your work

- `npm run build` — type-check the project.
- `npm run test` — run the jest unit tests.
- `npx cdk synth` — synthesize the CloudFormation template.
- `npx cdk diff` — compare against the deployed stack. It creates a temporary change set in the account.
- `uv run pytest` in `stacks/route53-ddns` — run the updater's tests.
- `uv run pytest` in `stacks/budgets-home-lab-cost` — run the cost service's tests.
- `pre-commit run --all-files` — check all files against `.editorconfig`.

## Working style

- Don't stage or commit. Never commit private keys or `.env` files.
- Don't deploy without asking. `npx cdk deploy` changes a real AWS account. Read-only AWS CLI calls are fine.
- Treat ASD-STE100 as a guideline for docs and comments: short sentences, active voice, commands. Don't enforce its approved-word list.

## More resources

- [AWS CDK Reference](https://docs.aws.amazon.com/cdk/api/)
