import * as cdk from 'aws-cdk-lib/core';
import { Construct } from 'constructs';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as ses from 'aws-cdk-lib/aws-ses';
import { isInZone, normalizeName } from './dns-names';

export interface AddyStackProps extends cdk.StackProps {
  readonly maskDomain: string;
  readonly mailHost: string;
  readonly parentZone: route53.HostedZoneAttributes;
}

export class AddyStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: AddyStackProps) {
    super(scope, id, { ...props, terminationProtection: true });

    const maskDomain = normalizeName(props.maskDomain);
    const mailHost = normalizeName(props.mailHost);
    const parentZoneName = normalizeName(props.parentZone.zoneName);

    // Stop the synth if the settings would change the email of the parent domain, or if mail would loop
    if (!maskDomain.endsWith(`.${parentZoneName}`)) {
      throw new Error(`maskDomain ${maskDomain} is not under the parent zone ${parentZoneName}`);
    }
    if (isInZone(mailHost, maskDomain)) {
      throw new Error(`mailHost ${mailHost} is in ${maskDomain}, which has no A records`);
    }

    // Reference the parent zone by its ID, so that the stack needs no lookups.
    // The records go in this zone, because a zone for a few records would cost more than the email
    const parentZone = route53.HostedZone.fromHostedZoneAttributes(this, 'ParentZone', {
      hostedZoneId: props.parentZone.hostedZoneId,
      zoneName: parentZoneName,
    });

    // Send the mail for the masks to addy.io on the VPS
    new route53.MxRecord(this, 'MxRecord', {
      zone: parentZone,
      recordName: maskDomain,
      values: [{ priority: 10, hostName: `${mailHost}.` }],
      ttl: cdk.Duration.minutes(5),
    });

    // Verify the domain in SES so that addy.io can forward and reply through it
    const identity = new ses.EmailIdentity(this, 'EmailIdentity', {
      identity: ses.Identity.domain(maskDomain),
      dkimIdentity: ses.DkimIdentity.easyDkim(ses.EasyDkimSigningKeyLength.RSA_2048_BIT),
    });

    // The names already include the zone name, so use the L1 construct. The L2 construct would add the zone name again
    identity.dkimRecords.forEach((record, i) => {
      new route53.CfnRecordSet(this, `DkimRecord${i + 1}`, {
        hostedZoneId: parentZone.hostedZoneId,
        name: record.name,
        type: 'CNAME',
        resourceRecords: [record.value],
        ttl: '1800',
      });
    });

    // Let only SES send email from the domain
    new route53.TxtRecord(this, 'SpfRecord', {
      zone: parentZone,
      recordName: maskDomain,
      values: ['v=spf1 include:amazonses.com -all'],
    });

    // Add the DMARC record that the SES console recommends
    new route53.TxtRecord(this, 'DmarcRecord', {
      zone: parentZone,
      recordName: `_dmarc.${maskDomain}`,
      values: ['v=DMARC1; p=none;'],
    });
  }
}
