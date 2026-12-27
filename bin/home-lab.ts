#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { AddyStack } from '../lib/addy-stack';
import { NasDnsStack } from '../lib/nas-dns-stack';
import { PangolinVpsStack } from '../lib/pangolin-vps-stack';
import { addySettings, costAllocationTag, nasDnsSettings, pangolinVpsSettings } from '../lib/settings';

const app = new cdk.App();
// Cost Explorer groups the costs of the home lab by this tag, after you activate it as a cost allocation tag
cdk.Tags.of(app).add(costAllocationTag.key, costAllocationTag.value);
new NasDnsStack(app, 'NasDnsStack', nasDnsSettings);
new PangolinVpsStack(app, 'PangolinVpsStack', pangolinVpsSettings);
new AddyStack(app, 'AddyStack', addySettings);
