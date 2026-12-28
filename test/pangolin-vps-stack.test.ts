// Add a test only for a problem that the `npx cdk deploy` command does not find.
// The problem must also cause the deployed application to fail.
// Test the connections between the resources, a property of the template, or the bootstrap script.
// Do not write configuration values (for example, ports, sizes, and names) again in the test. Import them from lib/settings.ts.
// Check each test both ways: it fails on a broken template, and it passes after a legitimate change to the settings.

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as cdk from 'aws-cdk-lib/core';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { PangolinVpsStack, PangolinVpsStackProps } from '../lib/pangolin-vps-stack';
import { pangolinVpsSettings } from '../lib/settings';

// Use the feature flags in cdk.json, so that the stack synthesizes as it does for a deploy
const { context } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cdk.json'), 'utf8'));
// Use a dummy account, so that the template does not depend on the AWS credentials
const createStack = (props: PangolinVpsStackProps) =>
  new PangolinVpsStack(new cdk.App({ context }), 'MyTestStack', { ...props, env: { ...props.env, account: '123456789012' } });
const template = Template.fromStack(createStack(pangolinVpsSettings));

const zones = template.findResources('AWS::Route53::HostedZone');
const [zoneId] = Object.keys(zones);
const zoneName = zones[zoneId].Properties.Name;

const parentZoneId = pangolinVpsSettings.parentZone.hostedZoneId;

const findIdentity = (domain: string) => Object.keys(template.findResources('AWS::SES::EmailIdentity', {
  Properties: { EmailIdentity: domain },
}))[0];

test('DNS records point at the VPS', () => {
  for (const name of [zoneName, `*.${zoneName}`]) {
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: name,
      Type: 'A',
      HostedZoneId: { Ref: zoneId },
      ResourceRecords: [pangolinVpsSettings.vpsIp],
    });
  }
});

test('Parent zone delegates to the new hosted zone', () => {
  template.hasResourceProperties('AWS::Route53::RecordSet', {
    Name: zoneName,
    Type: 'NS',
    HostedZoneId: parentZoneId,
    ResourceRecords: { 'Fn::GetAtt': [zoneId, 'NameServers'] },
  });
});

test('SES verifies the domain with DKIM records in the hosted zone', () => {
  const identityId = findIdentity(pangolinVpsSettings.zoneName);
  for (const n of [1, 2, 3]) {
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: { 'Fn::GetAtt': [identityId, `DkimDNSTokenName${n}`] },
      Type: 'CNAME',
      HostedZoneId: { Ref: zoneId },
      ResourceRecords: [{ 'Fn::GetAtt': [identityId, `DkimDNSTokenValue${n}`] }],
    });
  }
});

test('SES verifies the mask domain with DKIM records in the parent zone', () => {
  const identityId = findIdentity(pangolinVpsSettings.maskDomain);
  for (const n of [1, 2, 3]) {
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      // SES gives the full name, so only the final dot can follow it
      Name: { 'Fn::Join': ['', [{ 'Fn::GetAtt': [identityId, `DkimDNSTokenName${n}`] }, '.']] },
      Type: 'CNAME',
      HostedZoneId: parentZoneId,
      ResourceRecords: [{ 'Fn::GetAtt': [identityId, `DkimDNSTokenValue${n}`] }],
    });
  }
});

test('Email for the masks goes to a name that points at the VPS', () => {
  const vpsNames = pangolinVpsSettings.zoneName.replace(/\./g, '\\.');
  template.hasResourceProperties('AWS::Route53::RecordSet', {
    Name: `${pangolinVpsSettings.maskDomain}.`,
    Type: 'MX',
    HostedZoneId: parentZoneId,
    ResourceRecords: [Match.stringLikeRegexp(`^\\d+ ([^ ]+\\.)?${vpsNames}$`)],
  });
});

test.each(['bootstrap.sh', 'backup.sh', 'backup-pangolin.sh', 'backup-addy.sh'])('%s is valid bash', (script) => {
  execFileSync('bash', ['-n', path.join(__dirname, '..', 'pangolin-vps', script)]);
});

test.each<[string, Partial<PangolinVpsStackProps>, RegExp]>([
  ['a zone outside the parent zone', { zoneName: `not${pangolinVpsSettings.parentZone.zoneName}` }, /is not under the parent zone/],
  ['a VPS IP that is not IPv4', { vpsIp: 'fd00::1' }, /is not an IPv4 address/],
  ['a mask domain outside the parent zone', { maskDomain: `not${pangolinVpsSettings.parentZone.zoneName}` }, /must be under the parent zone/],
  ['a mask domain in the delegated zone', { maskDomain: `mask.${pangolinVpsSettings.zoneName}` }, /must be under the parent zone/],
])('Synth rejects %s', (_, settings, error) => {
  expect(() => createStack({ ...pangolinVpsSettings, ...settings })).toThrow(error);
});
