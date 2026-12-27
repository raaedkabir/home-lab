// Add a test only for a problem that the `npx cdk deploy` command does not find.
// The problem must also cause the deployed application to fail.
// Do not write configuration values (for example, ports, sizes, and names) again in the test. Import them from lib/settings.ts.
// Check each test both ways: it fails on a broken template, and it passes after a legitimate change to the settings.

import * as fs from 'fs';
import * as path from 'path';
import * as cdk from 'aws-cdk-lib/core';
import { Template } from 'aws-cdk-lib/assertions';
import { AddyStack, AddyStackProps } from '../lib/addy-stack';
import { isInZone } from '../lib/dns-names';
import { addySettings, pangolinVpsSettings } from '../lib/settings';

// Use the feature flags in cdk.json, so that the stack synthesizes as it does for a deploy
const { context } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cdk.json'), 'utf8'));
// Use a dummy account, so that the template does not depend on the AWS credentials
const createStack = (props: AddyStackProps) =>
  new AddyStack(new cdk.App({ context }), 'MyTestStack', { ...props, env: { ...props.env, account: '123456789012' } });
const template = Template.fromStack(createStack(addySettings));

const [identityId] = Object.keys(template.findResources('AWS::SES::EmailIdentity'));

test('Mail for the masks goes to a name that points at the VPS', () => {
  expect(isInZone(addySettings.mailHost, pangolinVpsSettings.zoneName)).toBe(true);
  template.hasResourceProperties('AWS::Route53::RecordSet', {
    Name: `${addySettings.maskDomain}.`,
    Type: 'MX',
    HostedZoneId: addySettings.parentZone.hostedZoneId,
    ResourceRecords: [`10 ${addySettings.mailHost}.`],
  });
});

test('SES verifies the domain with DKIM records in the parent zone', () => {
  for (const n of [1, 2, 3]) {
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: { 'Fn::GetAtt': [identityId, `DkimDNSTokenName${n}`] },
      Type: 'CNAME',
      HostedZoneId: addySettings.parentZone.hostedZoneId,
      ResourceRecords: [{ 'Fn::GetAtt': [identityId, `DkimDNSTokenValue${n}`] }],
    });
  }
});

test('addy.io uses the domains that the stack sets up', () => {
  const compose = fs.readFileSync(path.join(__dirname, '..', 'stacks', 'addy', 'compose.yaml'), 'utf8');
  expect(compose).toContain(`ANONADDY_DOMAIN: ${addySettings.maskDomain}\n`);
  expect(compose).toContain(`ANONADDY_HOSTNAME: ${addySettings.mailHost}\n`);
});

test.each<[string, Partial<AddyStackProps>, RegExp]>([
  ['the parent domain as the mask domain', { maskDomain: addySettings.parentZone.zoneName }, /is not under the parent zone/],
  ['a mail host in the mask domain', { mailHost: `mail.${addySettings.maskDomain}` }, /has no A records/],
])('Synth rejects %s', (_, settings, error) => {
  expect(() => createStack({ ...addySettings, ...settings })).toThrow(error);
});
