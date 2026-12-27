# Home lab

Configuration for the TrueNAS home lab. `nas.raaedkabir.com` points to the public IP address of the home network, and `*.nas.raaedkabir.com` points to the NAS on the LAN. `*.homelab.raaedkabir.com` reaches the NAS from outside through Pangolin on a VPS, without open ports at home.

This CDK app creates the AWS resources for the home lab. It has three stacks:

- `NasDnsStack` manages the `nas.raaedkabir.com` hosted zone and the Amazon SES identity for that domain. The updater in `stacks/route53-ddns` keeps the `nas.raaedkabir.com` A record on the public IPv4 address of the home network (see `stacks/route53-ddns/README.md`)
- `PangolinVpsStack` manages the `homelab.raaedkabir.com` hosted zone and the SES identity that Pangolin sends email from. `pangolin-vps/README.md` describes how to set up the VPS
- `AddyStack` manages the DNS records and the SES identity of `mask.raaedkabir.com`, the domain of the email masks. `stacks/addy/README.md` describes how to set up addy.io on the VPS

The settings (region, names, and IP addresses) are in `lib/settings.ts`. The app and the tests read them from there. The app deploys to the account of your AWS credentials, so that the account ID is not in the repo.

`stacks/` has one folder for each Docker Compose stack, with `compose.yaml`, `.env.example`, and the files that the stack builds. Each stack keeps its credentials in `.env`, which git ignores. To make one, copy `.env.example`.

## Architecture Diagram

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/architecture-dark.svg">
  <img alt="Architecture of the home lab and AWS resources" src="docs/architecture/architecture-light.svg">
</picture>

To change the diagram, see `docs/architecture/README.md`.

## What NasDnsStack deploys

- Route 53 hosted zone for `nas.raaedkabir.com`. The `raaedkabir.com` zone delegates to it with an NS record that the stack owns. The TTL of that record is 1 hour, so that resolvers find a rebuilt zone quickly
- `*.nas.raaedkabir.com` A record to the LAN IP address of the NAS (`wildcardIp`)
- SES domain identity for `nas.raaedkabir.com` in ca-central-1, with Easy DKIM (2048-bit keys). Its three DKIM records and a DMARC record are in the hosted zone
- IAM user `route53-ddns` for the updater. It can read the records in the zone, and it can UPSERT only the A records of the names in `ddnsRecordNames`
- IAM user `route53-nginx-proxy-manager` for Nginx Proxy Manager. It can get Let's Encrypt certificates with DNS challenges: it can find the zone, and UPSERT and DELETE only the TXT records at `_acme-challenge.*` in it
- AWS Budget `home-lab`, with the monthly limit `monthlyBudgetUsd` from `lib/settings.ts`. It has only the costs of resources with the cost allocation tag `project` = `home-lab`, and it sends no alerts
- IAM user `budgets-home-lab-cost` for the home lab cost service (`stacks/budgets-home-lab-cost`), which shows the spend of the budget in Home Assistant. It can only read the `home-lab` budget
- IAM group `home-lab` with the IAM users of the home lab: `route53-ddns`, `route53-nginx-proxy-manager`, `budgets-home-lab-cost`, and the SMTP users `ses-truenas`, `ses-pangolin`, and `ses-addy`. The group has no policies. The SES console creates the SMTP users, so the stack only adds them to the group
- Termination protection on the stack

The stack does not create the `nas.raaedkabir.com` A record. The updater creates and owns it, so that a deploy cannot set an old IP address.

## Deploy NasDnsStack

Run the commands in this folder, except where a step says something different.

The stack adds the SMTP users `ses-truenas` (TrueNAS email), `ses-pangolin` (Pangolin email), and `ses-addy` (addy.io email) to the `home-lab` group, so they must exist before the deploy. To create a missing one, open the SES console in ca-central-1, choose SMTP settings, select IAM SMTP credentials, and enter the user name. Keep its SMTP username and password.

1. Make sure that the AWS CLI uses the home lab account. Then install the dependencies and compare the stack with what is deployed:

   ```zsh
   aws sts get-caller-identity
   npm ci
   npx cdk diff NasDnsStack
   ```

2. Deploy the stack. `npx cdk deploy` asks you to approve the IAM changes. Keep the `HostedZoneId` and `NameServers` outputs:

   ```zsh
   npx cdk deploy NasDnsStack
   ```

3. After the first deploy, set up the updater, as `stacks/route53-ddns/README.md` describes. The updater creates the `nas.raaedkabir.com` A record. Until it does, `nas.raaedkabir.com` has no address.

   Then give Nginx Proxy Manager its access key. Run the `CreateDnsChallengeAccessKeyCommand` output, and put the key in the Route 53 DNS credentials of Nginx Proxy Manager.

   To show the cost of the home lab in Home Assistant, set up the service in `stacks/budgets-home-lab-cost`, as its `README.md` describes.

4. Check the delegation and the records:

   ```zsh
   dig +short NS nas.raaedkabir.com @1.1.1.1                     # the NameServers output
   dig +short nas.raaedkabir.com @<a new name server>            # the public IP address
   dig +short test.nas.raaedkabir.com @<a new name server>       # wildcardIp, from the wildcard record
   ```

   In the SES console (ca-central-1), the identity must show as verified, and DKIM as successful. SES checks the DKIM records again automatically, usually within minutes. You can also check with the CLI. The output must be `true` and `"SUCCESS"`:

   ```zsh
   aws sesv2 get-email-identity --email-identity nas.raaedkabir.com --region ca-central-1 \
     --query '[VerifiedForSendingStatus, DkimAttributes.Status]'
   ```

## What PangolinVpsStack deploys

- Route 53 hosted zone for `homelab.raaedkabir.com`. The `raaedkabir.com` zone delegates to it with an NS record that the stack owns, and its `homelab` and `*.homelab` A records point to the VPS IP address (`vpsIp` in `lib/settings.ts`)
- SES domain identity for `homelab.raaedkabir.com` in ca-central-1, with Easy DKIM (2048-bit keys), so that Pangolin can send email from that domain. Its three DKIM records and a DMARC record are in the hosted zone
- Termination protection on the stack

## Deploy PangolinVpsStack

Make sure that the AWS CLI uses the home lab account. Then deploy the stack in this folder:

```zsh
aws sts get-caller-identity
npm ci
npx cdk deploy PangolinVpsStack
```

If the output has `CreateSmtpUser`, the `ses-pangolin` IAM user that Pangolin sends email with does not exist. Create it in the SES console as the output says, and keep its SMTP username and password for the Pangolin installer (step 5 in `pangolin-vps/README.md`). Then run `npx cdk context --clear`, so that the next deploy finds the user.

## What AddyStack deploys

- MX record for `mask.raaedkabir.com` in the `raaedkabir.com` zone. It points to addy.io on the VPS (`mailHost` in `lib/settings.ts`)
- SES domain identity for `mask.raaedkabir.com` in ca-central-1, with Easy DKIM (2048-bit keys). Its three DKIM records, an SPF record, and a DMARC record are in the `raaedkabir.com` zone
- Termination protection on the stack

The stack has no hosted zone of its own, and it does not change the email of `raaedkabir.com`. To deploy it, follow `stacks/addy/README.md`.

## Notes

- If an SCP or IAM policy denies requests outside ca-central-1 with `aws:RequestedRegion`, it must exempt `route53:*`. Route 53 is global, and its API calls count as us-east-1. IAM calls also count as us-east-1, so the deploy and `aws iam create-access-key` also need `iam:*` exempted.
- The SES console created `ses-truenas` as `HomeLab`. It was renamed with `aws iam update-user --user-name HomeLab --new-user-name ses-truenas`. A rename keeps the access key, so the SMTP username and password in TrueNAS still work.
- To add a dynamic name, add it to `ddnsRecordNames` in `lib/settings.ts` and deploy. Then add it to `RECORD_NAMES` in the `.env` file of the updater. The IAM policy refuses names that are not in `ddnsRecordNames`.
- The synth stops if the settings are wrong: each DDNS name must be in the zone, the zone must be under the parent zone, the wildcard cannot be a DDNS name, and the wildcard IP address must be IPv4. The synth also validates the template against the default CloudFormation rules (`@aws-cdk/core:validateAgainstDefaultRules`). The stack has no findings now. To accept an intentional finding, acknowledge its ID with a reason: `cdk.Validations.of(scope).acknowledge({ id, reason })`.
- `npm test` synthesizes the stacks with the feature flags in `cdk.json`, as a deploy does.
- The app has three stacks, so name the stack in `npx cdk deploy`. `npx cdk diff` without a name compares all stacks.
- The app tags each resource that supports tags with `project` = `home-lab` (`costAllocationTag` in `lib/settings.ts`). The `home-lab` budget filters on the same tag. To see the cost of the home lab in Cost Explorer, activate `project` in the Billing console under Cost allocation tags. The key shows there up to 24 hours after a deploy adds the tag, and activation takes up to 24 hours more. Cost Explorer has the tagged costs only from the activation onward. The resources got the tag on 2026-12-18, and the key is active since that day.
- If the first deploy of `NasDnsStack` fails, the stack stays in the `ROLLBACK_COMPLETE` state with termination protection on. Turn off termination protection, so that `npx cdk deploy` can delete the failed stack, and then deploy again:

  ```zsh
  aws cloudformation update-termination-protection --no-enable-termination-protection \
    --stack-name NasDnsStack --region ca-central-1
  ```

- If `NasDnsStack` creates the zone again, for example after you delete the stack, the zone gets a new ID. Set `HOSTED_ZONE_ID` in the `.env` file of the updater to the new `HostedZoneId` output, and change anything else that uses the old ID.
- To delete `NasDnsStack`, first turn off termination protection, delete the access keys of `route53-ddns` and `route53-nginx-proxy-manager`, and delete the A records that the updater created. CloudFormation did not create these, and they stop the deletion of the user and the zone.
- To delete `PangolinVpsStack`, first turn off termination protection with `aws cloudformation update-termination-protection --no-enable-termination-protection --stack-name PangolinVpsStack --region ca-central-1`. Then `npx cdk destroy PangolinVpsStack` deletes the hosted zone, its DNS records, and the SES identity. It does not change the VPS or the `ses-pangolin` IAM user.
