import type * as cdk from 'aws-cdk-lib/core';
import type { NasDnsStackProps } from './nas-dns-stack';

// The app and the tests use these settings. Write each value only here

// AWS account and region of the home lab. The account comes from the AWS credentials that the CDK CLI uses,
// so that the account ID stays out of this public repo. Route 53 and IAM are global, so the region sets where the SES identity is
export const env: cdk.Environment = { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'ca-central-1' };

export const nasDnsSettings: NasDnsStackProps = {
  env,
  zoneName: 'nas.raaedkabir.com',
  // The existing raaedkabir.com zone, which delegates zoneName to the new zone
  parentZone: { hostedZoneId: 'Z08293561FBZIVPYRYPNY', zoneName: 'raaedkabir.com' },
  // LAN IPv4 address of the NAS, for *.nas.raaedkabir.com
  wildcardIp: '192.168.18.167',
  // Names that the updater (stacks/route53-ddns) keeps on the public IP address. The stack does not create these A records
  ddnsRecordNames: ['nas.raaedkabir.com'],
};
