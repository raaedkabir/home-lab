import type * as cdk from 'aws-cdk-lib/core';
import type { NasDnsStackProps } from './nas-dns-stack';
import type { PangolinVpsStackProps } from './pangolin-vps-stack';

// The app and the tests use these settings. Write each value only here

// AWS account and region of the home lab. The account comes from the AWS credentials that the CDK CLI uses,
// so that the account ID stays out of this public repo. Route 53 and IAM are global, so the region sets where the SES identity is
export const env: cdk.Environment = { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'ca-central-1' };

// Tag on each resource of the app. Cost Explorer and the home-lab budget use it to find the costs of the home lab
export const costAllocationTag = { key: 'project', value: 'home-lab' };

// The existing raaedkabir.com zone. Each stack delegates its zone from it
const parentZone = { hostedZoneId: 'Z08293561FBZIVPYRYPNY', zoneName: 'raaedkabir.com' };

export const nasDnsSettings: NasDnsStackProps = {
  env,
  zoneName: 'nas.raaedkabir.com',
  parentZone,
  // LAN IPv4 address of the NAS, for *.nas.raaedkabir.com
  wildcardIp: '192.168.18.167',
  // Names that the updater (stacks/route53-ddns) keeps on the public IP address. The stack does not create these A records
  ddnsRecordNames: ['nas.raaedkabir.com'],
  costAllocationTag,
  // Monthly limit of the home-lab budget, in USD
  monthlyBudgetUsd: 5,
};

export const pangolinVpsSettings: PangolinVpsStackProps = {
  env,
  zoneName: 'homelab.raaedkabir.com',
  parentZone,
  // Public IPv4 address of the VPS that runs Pangolin
  vpsIp: '172.245.123.11',
  // Domain of the email masks from addy.io, which also runs on the VPS
  maskDomain: 'mask.raaedkabir.com',
};
