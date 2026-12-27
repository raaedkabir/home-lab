import * as net from 'net';
import * as cdk from 'aws-cdk-lib/core';
import * as cxschema from 'aws-cdk-lib/cloud-assembly-schema';
import { Construct } from 'constructs';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as ses from 'aws-cdk-lib/aws-ses';
import { isInZone, normalizeName } from './dns-names';

export interface PangolinVpsStackProps extends cdk.StackProps {
  readonly zoneName: string;
  readonly parentZone: route53.HostedZoneAttributes;
  readonly vpsIp: string;
  readonly maskDomain: string;
}

export class PangolinVpsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: PangolinVpsStackProps) {
    super(scope, id, { ...props, terminationProtection: true });

    const zoneName = normalizeName(props.zoneName);
    const parentZoneName = normalizeName(props.parentZone.zoneName);
    const maskDomain = normalizeName(props.maskDomain);

    // Stop the synth if the settings would create records in the wrong place
    if (!zoneName.endsWith(`.${parentZoneName}`)) {
      throw new Error(`zoneName ${zoneName} is not under the parent zone ${parentZoneName}`);
    }
    if (!net.isIPv4(props.vpsIp)) {
      throw new Error(`vpsIp ${props.vpsIp} is not an IPv4 address`);
    }
    if (!maskDomain.endsWith(`.${parentZoneName}`) || isInZone(maskDomain, zoneName)) {
      throw new Error(`maskDomain ${maskDomain} must be under the parent zone ${parentZoneName}, and not in ${zoneName}`);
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

    // Send the zone name and all other names in it to the VPS
    new route53.ARecord(this, 'ApexRecord', {
      zone,
      recordName: zoneName,
      target: route53.RecordTarget.fromIpAddresses(props.vpsIp),
      ttl: cdk.Duration.minutes(5),
    });
    new route53.ARecord(this, 'WildcardRecord', {
      zone,
      recordName: `*.${zoneName}`,
      target: route53.RecordTarget.fromIpAddresses(props.vpsIp),
      ttl: cdk.Duration.minutes(5),
    });

    // Verify the domain in SES so that Pangolin can send email from it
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

    // Verify the domain of the email masks in SES so that addy.io can send email from it
    // Its records are in the parent zone, so the stack must add the DKIM records itself
    const maskIdentity = new ses.EmailIdentity(this, 'MaskEmailIdentity', {
      identity: ses.Identity.domain(maskDomain),
      dkimIdentity: ses.DkimIdentity.easyDkim(ses.EasyDkimSigningKeyLength.RSA_2048_BIT),
    });
    maskIdentity.dkimRecords.forEach((record, i) => {
      new route53.CnameRecord(this, `MaskDkimRecord${i + 1}`, {
        zone: parentZone,
        // The name is already complete. Without the final dot, CDK adds the zone name to it again
        recordName: `${record.name}.`,
        domainName: record.value,
      });
    });

    // Send the email for the masks to addy.io on the VPS
    // The wildcard record above has the address of the mail host
    new route53.MxRecord(this, 'MaskMxRecord', {
      zone: parentZone,
      recordName: maskDomain,
      values: [{ hostName: `addy.${zoneName}`, priority: 10 }],
    });

    // Add the DMARC record that the SES console recommends
    new route53.TxtRecord(this, 'MaskDmarcRecord', {
      zone: parentZone,
      recordName: `_dmarc.${maskDomain}`,
      values: ['v=DMARC1; p=none;'],
    });

    // Check for the IAM user that Pangolin sends email with
    // CDK keeps the result in cdk.context.json, so run `npx cdk context --clear` after you create the user
    const smtpUserName = 'ses-pangolin';
    const smtpUsers = cdk.ContextProvider.getValue(this, {
      provider: cxschema.ContextProvider.CC_API_PROVIDER,
      props: {
        typeName: 'AWS::IAM::User',
        exactIdentifier: smtpUserName,
        propertiesToReturn: ['Arn'],
      },
      dummyValue: [],
      mustExist: false,
    }).value;

    if (smtpUsers.length === 0) {
      new cdk.CfnOutput(this, 'CreateSmtpUser', {
        value: `The IAM user ${smtpUserName} does not exist. In the SES console (https://console.aws.amazon.com/ses/home?region=${this.region}), choose SMTP settings, select IAM SMTP credentials, and enter ${smtpUserName} as the user name. Then run "npx cdk context --clear"`,
      });
    }
  }
}
