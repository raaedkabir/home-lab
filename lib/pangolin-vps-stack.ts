import * as net from 'net';
import * as cdk from 'aws-cdk-lib/core';
import { Construct } from 'constructs';
import * as route53 from 'aws-cdk-lib/aws-route53';
import { normalizeName } from './dns-names';

export interface PangolinVpsStackProps extends cdk.StackProps {
  readonly zoneName: string;
  readonly parentZone: route53.HostedZoneAttributes;
  readonly vpsIp: string;
}

export class PangolinVpsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: PangolinVpsStackProps) {
    super(scope, id, { ...props, terminationProtection: true });

    const zoneName = normalizeName(props.zoneName);
    const parentZoneName = normalizeName(props.parentZone.zoneName);

    // Stop the synth if the settings would create records in the wrong place
    if (!zoneName.endsWith(`.${parentZoneName}`)) {
      throw new Error(`zoneName ${zoneName} is not under the parent zone ${parentZoneName}`);
    }
    if (!net.isIPv4(props.vpsIp)) {
      throw new Error(`vpsIp ${props.vpsIp} is not an IPv4 address`);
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
  }
}
