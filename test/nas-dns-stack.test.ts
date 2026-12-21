// Add a test only for a problem that the `npx cdk deploy` command does not find.
// The problem must also cause the deployed application to fail.
// Test the connections between the resources or a property of the template.
// Do not write configuration values (for example, names and IP addresses) again in the test. Import them from lib/settings.ts.
// Check each test both ways: it fails on a broken template, and it passes after a legitimate change to the settings.

import * as fs from 'fs';
import * as path from 'path';
import * as cdk from 'aws-cdk-lib/core';
import { Template } from 'aws-cdk-lib/assertions';
import { iamRecordName, NasDnsStack, NasDnsStackProps } from '../lib/nas-dns-stack';
import { nasDnsSettings } from '../lib/settings';

// Use the feature flags in cdk.json, so that the stack synthesizes as it does for a deploy
const { context } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cdk.json'), 'utf8'));
// Use a dummy account, so that the template does not depend on the AWS credentials
const createStack = (props: NasDnsStackProps) =>
  new NasDnsStack(new cdk.App({ context }), 'MyTestStack', { ...props, env: { ...props.env, account: '123456789012' } });
const template = Template.fromStack(createStack(nasDnsSettings));

const zones = template.findResources('AWS::Route53::HostedZone');
const [zoneId] = Object.keys(zones);
const zoneName = zones[zoneId].Properties.Name;

const [identityId] = Object.keys(template.findResources('AWS::SES::EmailIdentity'));
// Find each IAM user by its construct ID
const userIds = Object.keys(template.findResources('AWS::IAM::User'));
const ddnsUserId = userIds.find((id) => id.startsWith('DdnsUser'));
const dnsChallengeUserId = userIds.find((id) => id.startsWith('DnsChallengeUser'));
const costUserId = userIds.find((id) => id.startsWith('CostUser'));
const userStatements = (userId?: string) => Object.values(template.findResources('AWS::IAM::Policy', {
  Properties: { Users: [{ Ref: userId }] },
})).map((policy) => policy.Properties.PolicyDocument.Statement);
const records = Object.values(template.findResources('AWS::Route53::RecordSet')).map((r) => r.Properties);
const zoneArn = { 'Fn::Join': ['', ['arn:aws:route53:::hostedzone/', { Ref: zoneId }]] };

// Write a name as the template does: lowercase, with a final dot
const fqdn = (name: string) => name.toLowerCase().replace(/\.?$/, '.');

test('DDNS user can only UPSERT the DDNS A records in the new hosted zone', () => {
  // Route 53 compares lowercase names without the final dot, with '*' written as '\052'
  expect(iamRecordName('*.Home.Example.com.')).toBe('\\052.home.example.com');

  expect(userStatements(ddnsUserId)).toEqual([[
    {
      Effect: 'Allow',
      Action: 'route53:ChangeResourceRecordSets',
      Resource: zoneArn,
      Condition: {
        'ForAllValues:StringEquals': {
          'route53:ChangeResourceRecordSetsNormalizedRecordNames': nasDnsSettings.ddnsRecordNames.map(iamRecordName),
          'route53:ChangeResourceRecordSetsRecordTypes': ['A'],
          'route53:ChangeResourceRecordSetsActions': ['UPSERT'],
        },
      },
    },
    { Effect: 'Allow', Action: 'route53:ListResourceRecordSets', Resource: zoneArn },
  ]]);
});

test('Nginx Proxy Manager user can change only the DNS challenge TXT records in the new hosted zone', () => {
  const statements = userStatements(dnsChallengeUserId).flat();
  // Certbot also lists the zones to find the zone, and waits for each change
  expect(statements).toContainEqual({ Effect: 'Allow', Action: 'route53:ListHostedZones', Resource: '*' });
  expect(statements).toContainEqual({ Effect: 'Allow', Action: 'route53:GetChange', Resource: 'arn:aws:route53:::change/*' });

  const change = statements.find((statement) => statement.Action === 'route53:ChangeResourceRecordSets');
  expect(change.Resource).toEqual(zoneArn);
  expect(change.Condition['ForAllValues:StringEquals']).toEqual({
    'route53:ChangeResourceRecordSetsRecordTypes': ['TXT'],
    'route53:ChangeResourceRecordSetsActions': ['UPSERT', 'DELETE'],
  });

  // Route 53 matches the normalized names against the StringLike patterns. '*' matches any characters
  const patterns: string[] = change.Condition['ForAllValues:StringLike']['route53:ChangeResourceRecordSetsNormalizedRecordNames'];
  const toRegExp = (pattern: string) => new RegExp(`^${pattern.replace(/[.\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  const allowed = (name: string) => patterns.some((pattern) => toRegExp(pattern).test(iamRecordName(name)));
  const zone = nasDnsSettings.zoneName;
  // Certbot writes _acme-challenge.<name>. A certificate for *.<zone> uses the name of the zone
  for (const name of [zone, `app.${zone}`, `a.b.${zone}`]) {
    expect(allowed(`_acme-challenge.${name}`)).toBe(true);
  }
  for (const name of [zone, `*.${zone}`, `_dmarc.${zone}`, `_acme-challenge.not${zone}`, ...nasDnsSettings.ddnsRecordNames]) {
    expect(allowed(name)).toBe(false);
  }
});

test('Cost user can read only the home lab budget, which filters on the cost allocation tag', () => {
  const [budget] = Object.values(template.findResources('AWS::Budgets::Budget')).map((b) => b.Properties.Budget);
  // A budget finds a user-defined tag only with the "user:" prefix on the key
  const { key, value } = nasDnsSettings.costAllocationTag;
  expect(budget.FilterExpression).toEqual({ Tags: { Key: `user:${key}`, Values: [value] } });

  // The ARN of a budget has no region
  expect(userStatements(costUserId)).toEqual([[{
    Effect: 'Allow',
    Action: 'budgets:ViewBudget',
    Resource: `arn:aws:budgets::123456789012:budget/${budget.BudgetName}`,
  }]]);
});

test('Stack does not create the DDNS records', () => {
  const aRecordNames = records.filter((record) => record.Type === 'A').map((record) => fqdn(record.Name));
  for (const name of nasDnsSettings.ddnsRecordNames) {
    expect(aRecordNames).not.toContain(fqdn(name));
  }
});

test('Parent zone delegates to the new hosted zone', () => {
  template.hasResourceProperties('AWS::Route53::RecordSet', {
    Name: zoneName,
    Type: 'NS',
    HostedZoneId: nasDnsSettings.parentZone.hostedZoneId,
    ResourceRecords: { 'Fn::GetAtt': [zoneId, 'NameServers'] },
  });
});

test('SES verifies the domain with DKIM records in the new hosted zone', () => {
  for (const n of [1, 2, 3]) {
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: { 'Fn::GetAtt': [identityId, `DkimDNSTokenName${n}`] },
      Type: 'CNAME',
      HostedZoneId: { Ref: zoneId },
      ResourceRecords: [{ 'Fn::GetAtt': [identityId, `DkimDNSTokenValue${n}`] }],
    });
  }
});

test('Every other record is in the new hosted zone, not in the parent zone', () => {
  const others = records.filter((record) => !(record.Type === 'NS' && record.Name === zoneName));
  expect(others.map((record) => [record.Type, record.Name, record.HostedZoneId]))
    .toEqual(others.map((record) => [record.Type, record.Name, { Ref: zoneId }]));
});

test.each<[string, Partial<NasDnsStackProps>, RegExp]>([
  ['a DDNS name outside the zone', { ddnsRecordNames: [`not${nasDnsSettings.zoneName}`] }, /is not in/],
  ['a zone outside the parent zone', {
    zoneName: `not${nasDnsSettings.parentZone.zoneName}`,
    ddnsRecordNames: [`not${nasDnsSettings.parentZone.zoneName}`],
  }, /is not under the parent zone/],
  ['the wildcard as a DDNS name', { ddnsRecordNames: [`*.${zoneName.toUpperCase()}`] }, /cannot be a DDNS name/],
  ['a wildcard IP that is not IPv4', { wildcardIp: 'fd00::1' }, /is not an IPv4 address/],
])('Synth rejects %s', (_, settings, error) => {
  expect(() => createStack({ ...nasDnsSettings, ...settings })).toThrow(error);
});
