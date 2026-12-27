import * as net from 'net';
import * as cdk from 'aws-cdk-lib/core';
import { Construct } from 'constructs';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as ses from 'aws-cdk-lib/aws-ses';
import { isInZone, normalizeName } from './dns-names';

export interface NasDnsStackProps extends cdk.StackProps {
  readonly zoneName: string;
  readonly parentZone: route53.HostedZoneAttributes;
  readonly wildcardIp: string;
  readonly ddnsRecordNames: string[];
  readonly costAllocationTag: { readonly key: string; readonly value: string };
  readonly monthlyBudgetUsd: number;
}

export class NasDnsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: NasDnsStackProps) {
    super(scope, id, { ...props, terminationProtection: true });

    const zoneName = normalizeName(props.zoneName);
    const parentZoneName = normalizeName(props.parentZone.zoneName);
    const wildcardName = `*.${zoneName}`;
    const ddnsRecordNames = props.ddnsRecordNames.map(normalizeName);

    // Stop the synth if the settings would create records in the wrong place
    if (!zoneName.endsWith(`.${parentZoneName}`)) {
      throw new Error(`zoneName ${zoneName} is not under the parent zone ${parentZoneName}`);
    }
    for (const name of ddnsRecordNames) {
      if (!isInZone(name, zoneName)) {
        throw new Error(`ddnsRecordNames: ${name} is not in ${zoneName}`);
      }
    }
    if (ddnsRecordNames.includes(wildcardName)) {
      throw new Error(`ddnsRecordNames: ${wildcardName} cannot be a DDNS name, because the stack owns that record`);
    }
    if (!net.isIPv4(props.wildcardIp)) {
      throw new Error(`wildcardIp ${props.wildcardIp} is not an IPv4 address`);
    }

    // Create the new hosted zone
    const zone = new route53.PublicHostedZone(this, 'Zone', { zoneName });

    // Reference the parent zone by its ID, so that the stack needs no lookups
    const parentZone = route53.HostedZone.fromHostedZoneAttributes(this, 'ParentZone', {
      hostedZoneId: props.parentZone.hostedZoneId,
      zoneName: parentZoneName,
    });

    // Delegate the new zone from the parent zone
    // The short TTL lets resolvers find the name servers of a rebuilt zone quickly
    new route53.ZoneDelegationRecord(this, 'ZoneDelegationRecord', {
      zone: parentZone,
      recordName: zoneName,
      nameServers: zone.hostedZoneNameServers as string[],
      ttl: cdk.Duration.hours(1),
    });

    // Send all other names to the NAS on the LAN
    // The stack does not create the DDNS records. The updater creates them, so that a deploy cannot set an old IP address
    new route53.ARecord(this, 'WildcardRecord', {
      zone,
      recordName: wildcardName,
      target: route53.RecordTarget.fromIpAddresses(props.wildcardIp),
      ttl: cdk.Duration.minutes(5),
    });

    // Verify the domain in SES
    // This also adds the DKIM records to the hosted zone
    new ses.EmailIdentity(this, 'EmailIdentity', {
      identity: ses.Identity.publicHostedZone(zone),
      dkimIdentity: ses.DkimIdentity.easyDkim(ses.EasyDkimSigningKeyLength.RSA_2048_BIT),
    });

    // Add the DMARC record that the SES console recommends
    new route53.TxtRecord(this, 'DmarcRecord', {
      zone,
      recordName: '_dmarc',
      values: ['v=DMARC1; p=none;'],
    });

    // Create the IAM user for the updater (stacks/route53-ddns). It can read the records in the new zone,
    // and it can UPSERT only the A records of the DDNS names
    const ddnsUser = new iam.User(this, 'DdnsUser', { userName: 'route53-ddns' });
    ddnsUser.addToPolicy(new iam.PolicyStatement({
      actions: ['route53:ChangeResourceRecordSets'],
      resources: [zone.hostedZoneArn],
      conditions: {
        'ForAllValues:StringEquals': {
          'route53:ChangeResourceRecordSetsNormalizedRecordNames': ddnsRecordNames.map(iamRecordName),
          'route53:ChangeResourceRecordSetsRecordTypes': ['A'],
          'route53:ChangeResourceRecordSetsActions': ['UPSERT'],
        },
      },
    }));
    ddnsUser.addToPolicy(new iam.PolicyStatement({
      actions: ['route53:ListResourceRecordSets'],
      resources: [zone.hostedZoneArn],
    }));

    // Create the IAM user for Nginx Proxy Manager. It gets Let's Encrypt certificates with DNS challenges in the new zone.
    // Certbot finds the zone by its name, writes and then deletes a TXT record at _acme-challenge.<name>, and waits until
    // Route 53 applies each change. The user can change only those TXT records
    const dnsChallengeUser = new iam.User(this, 'DnsChallengeUser', { userName: 'route53-nginx-proxy-manager' });
    dnsChallengeUser.addToPolicy(new iam.PolicyStatement({ actions: ['route53:ListHostedZones'], resources: ['*'] }));
    dnsChallengeUser.addToPolicy(new iam.PolicyStatement({ actions: ['route53:GetChange'], resources: ['arn:aws:route53:::change/*'] }));
    dnsChallengeUser.addToPolicy(new iam.PolicyStatement({
      actions: ['route53:ChangeResourceRecordSets'],
      resources: [zone.hostedZoneArn],
      conditions: {
        // In StringLike, '*' matches any characters, so the second name covers each name below the zone
        'ForAllValues:StringLike': {
          'route53:ChangeResourceRecordSetsNormalizedRecordNames': [
            `_acme-challenge.${iamRecordName(zoneName)}`,
            `_acme-challenge.*.${iamRecordName(zoneName)}`,
          ],
        },
        'ForAllValues:StringEquals': {
          'route53:ChangeResourceRecordSetsRecordTypes': ['TXT'],
          'route53:ChangeResourceRecordSetsActions': ['UPSERT', 'DELETE'],
        },
      },
    }));

    // Track the cost of the home lab this month with a budget that filters on its cost allocation tag.
    // A budget finds a user-defined tag only with the "user:" prefix on the key
    const budgetName = 'home-lab';
    new budgets.CfnBudget(this, 'HomeLabBudget', {
      budget: {
        budgetName,
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: props.monthlyBudgetUsd, unit: 'USD' },
        filterExpression: {
          tags: { key: `user:${props.costAllocationTag.key}`, values: [props.costAllocationTag.value] },
        },
      },
    });

    // Create the IAM user for the service that serves the spend of the budget to Home Assistant (stacks/budgets-home-lab-cost).
    // It can only read that budget
    const costUser = new iam.User(this, 'CostUser', { userName: 'budgets-home-lab-cost' });
    costUser.addToPolicy(new iam.PolicyStatement({
      actions: ['budgets:ViewBudget'],
      resources: [this.formatArn({ service: 'budgets', region: '', resource: 'budget', resourceName: budgetName })],
    }));

    // Keep the IAM users of the home lab together in one group. The group has no policies.
    // The SES console created the SMTP users that TrueNAS, Pangolin, and addy.io send email with, so the stack adds them by name.
    // They must exist before the deploy
    const homeLabGroup = new iam.Group(this, 'HomeLabGroup', { groupName: 'home-lab' });
    homeLabGroup.addUser(ddnsUser);
    homeLabGroup.addUser(dnsChallengeUser);
    homeLabGroup.addUser(costUser);
    homeLabGroup.addUser(iam.User.fromUserName(this, 'TrueNasSmtpUser', 'ses-truenas'));
    homeLabGroup.addUser(iam.User.fromUserName(this, 'PangolinSmtpUser', 'ses-pangolin'));
    homeLabGroup.addUser(iam.User.fromUserName(this, 'AddySmtpUser', 'ses-addy'));

    new cdk.CfnOutput(this, 'HostedZoneId', {
      value: zone.hostedZoneId,
      description: 'HOSTED_ZONE_ID in stacks/route53-ddns/.env',
    });
    new cdk.CfnOutput(this, 'NameServers', {
      value: cdk.Fn.join(', ', zone.hostedZoneNameServers as string[]),
      description: 'Name servers of the new zone',
    });
    new cdk.CfnOutput(this, 'CreateAccessKeyCommand', {
      value: `aws iam create-access-key --user-name ${ddnsUser.userName}`,
      description: 'Run once, and put the key in stacks/route53-ddns/.env',
    });
    new cdk.CfnOutput(this, 'CreateDnsChallengeAccessKeyCommand', {
      value: `aws iam create-access-key --user-name ${dnsChallengeUser.userName}`,
      description: 'Run once, and put the key in the Route 53 DNS credentials of Nginx Proxy Manager',
    });
    new cdk.CfnOutput(this, 'BudgetName', {
      value: budgetName,
      description: 'BUDGET_NAME in stacks/budgets-home-lab-cost/.env',
    });
    new cdk.CfnOutput(this, 'CreateCostAccessKeyCommand', {
      value: `aws iam create-access-key --user-name ${costUser.userName}`,
      description: 'Run once, and put the key in stacks/budgets-home-lab-cost/.env',
    });
  }
}

// Write a name the way that the route53:ChangeResourceRecordSetsNormalizedRecordNames condition key does:
// lowercase, without the final dot, and with each character other than a-z, 0-9, '-', '_' and '.' as a
// three-digit octal escape (for example, '*' becomes '\052')
export function iamRecordName(name: string): string {
  return normalizeName(name).replace(/[^a-z0-9_.-]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`);
}
