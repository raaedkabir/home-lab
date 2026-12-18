#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { NasDnsStack } from '../lib/nas-dns-stack';
import { PangolinVpsStack } from '../lib/pangolin-vps-stack';
import { nasDnsSettings, pangolinVpsSettings } from '../lib/settings';

const app = new cdk.App();
// Cost Explorer groups the costs of the home lab by this tag, after you activate it as a cost allocation tag
cdk.Tags.of(app).add('project', 'home-lab');
new NasDnsStack(app, 'NasDnsStack', nasDnsSettings);
new PangolinVpsStack(app, 'PangolinVpsStack', pangolinVpsSettings);
