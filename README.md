# Home lab

Configuration for the TrueNAS home lab. `nas.raaedkabir.com` points to the public IP address of the home network, and `*.nas.raaedkabir.com` points to the NAS on the LAN. `*.homelab.raaedkabir.com` reaches the NAS from outside through Pangolin on an EC2 instance, without open ports at home.

This CDK app creates the AWS resources for the home lab. It has two stacks:

- `NasDnsStack` manages the `nas.raaedkabir.com` hosted zone and the Amazon SES identity for that domain. The updater in `stacks/route53-ddns` keeps the `nas.raaedkabir.com` A record on the public IPv4 address of the home network (see `stacks/route53-ddns/README.md`)
- `PangolinVpsStack` runs Pangolin on an EC2 instance, and manages the `homelab.raaedkabir.com` hosted zone that points to it. `pangolin-vps/README.md` describes how to set up Pangolin

The settings (region, names, and IP addresses) are in `lib/settings.ts`. The app and the tests read them from there. The app deploys to the account of your AWS credentials, so that the account ID is not in the repo.

`stacks/` has one folder for each Docker Compose stack, with `compose.yaml`, `.env.example`, and the files that the stack builds. Each stack keeps its credentials in `.env`, which git ignores. To make one, copy `.env.example`.

## What NasDnsStack deploys

- Route 53 hosted zone for `nas.raaedkabir.com`. The `raaedkabir.com` zone delegates to it with an NS record that the stack owns. The TTL of that record is 1 hour, so that resolvers find a rebuilt zone quickly
- `*.nas.raaedkabir.com` A record to the LAN IP address of the NAS (`wildcardIp`)
- SES domain identity for `nas.raaedkabir.com` in ca-central-1, with Easy DKIM (2048-bit keys). Its three DKIM records and a DMARC record are in the hosted zone
- IAM user `route53-ddns` for the updater. It can read the records in the zone, and it can UPSERT only the A records of the names in `ddnsRecordNames`
- IAM user `nginx-proxy-manager` for Nginx Proxy Manager. It can get Let's Encrypt certificates with DNS challenges: it can find the zone, and UPSERT and DELETE only the TXT records at `_acme-challenge.*` in it
- Termination protection on the stack

The stack does not create the `nas.raaedkabir.com` A record. The updater creates and owns it, so that a deploy cannot set an old IP address.

## Deploy NasDnsStack

Run the commands in this folder, except where a step says something different.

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

- `t3.micro` Ubuntu 24.04 instance in the default VPC with a 20GB encrypted disk, 2GB of swap and an Elastic IP
- Security group that allows SSH (22/tcp), HTTP/HTTPS (80, 443/tcp), WireGuard for sites (51820/udp) and clients (21820/udp), and ping
- Route 53 hosted zone for `homelab.raaedkabir.com`. The `raaedkabir.com` zone delegates to it with an NS record that the stack owns, and its `homelab` and `*.homelab` A records point to the Elastic IP
- The latest Pangolin installer in `/home/ubuntu/installer` downloaded on first boot
- Termination protection on the stack

## Deploy PangolinVpsStack

First generate the SSH key pair, as step 1 in `pangolin-vps/README.md` describes, because the stack reads `pangolin-vps/my-key-pair.pub`. Then make sure that the AWS CLI uses the home lab account, and deploy the stack in this folder:

```zsh
aws sts get-caller-identity
npm ci
npx cdk deploy PangolinVpsStack
```

## Notes

- If an SCP or IAM policy denies requests outside ca-central-1 with `aws:RequestedRegion`, it must exempt `route53:*`. Route 53 is global, and its API calls count as us-east-1. IAM calls also count as us-east-1, so the deploy and `aws iam create-access-key` also need `iam:*` exempted.
- To add a dynamic name, add it to `ddnsRecordNames` in `lib/settings.ts` and deploy. Then add it to `RECORD_NAMES` in the `.env` file of the updater. The IAM policy refuses names that are not in `ddnsRecordNames`.
- The synth stops if the settings are wrong: each DDNS name must be in the zone, the zone must be under the parent zone, the wildcard cannot be a DDNS name, and the wildcard IP address must be IPv4. The synth also validates the template against the default CloudFormation rules (`@aws-cdk/core:validateAgainstDefaultRules`). The stack has no findings now. To accept an intentional finding, acknowledge its ID with a reason: `cdk.Validations.of(scope).acknowledge({ id, reason })`.
- `npm test` synthesizes the stacks with the feature flags in `cdk.json`, as a deploy does.
- The app has two stacks, so name the stack in `npx cdk deploy`. `npx cdk diff` without a name compares both stacks.
- If the first deploy of `NasDnsStack` fails, the stack stays in the `ROLLBACK_COMPLETE` state with termination protection on. Turn off termination protection, so that `npx cdk deploy` can delete the failed stack, and then deploy again:

  ```zsh
  aws cloudformation update-termination-protection --no-enable-termination-protection \
    --stack-name NasDnsStack --region ca-central-1
  ```

- If `NasDnsStack` creates the zone again, for example after you delete the stack, the zone gets a new ID. Set `HOSTED_ZONE_ID` in the `.env` file of the updater to the new `HostedZoneId` output, and change anything else that uses the old ID.
- To delete `NasDnsStack`, first turn off termination protection, delete the access keys of `route53-ddns` and `nginx-proxy-manager`, and delete the A records that the updater created. CloudFormation did not create these, and they stop the deletion of the user and the zone.
- If you change the AMI, key pair, or disk of the Pangolin instance after you deploy, CloudFormation replaces the instance, which wipes the Pangolin install.
- `cdk.context.json` keeps the AMI ID, so a new Ubuntu release does not replace the instance. To use a newer image, run `npx cdk context` to find the key. Run `npx cdk context --reset <key>` and redeploy.
- To delete `PangolinVpsStack`, first turn off termination protection with `aws cloudformation update-termination-protection --no-enable-termination-protection --stack-name PangolinVpsStack --region ca-central-1`. Then `npx cdk destroy PangolinVpsStack` deletes all of the stack's resources. This includes the hosted zone, the Elastic IP, and the Pangolin data on the instance.
