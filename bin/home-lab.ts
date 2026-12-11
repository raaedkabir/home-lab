#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { NasDnsStack } from '../lib/nas-dns-stack';
import { PangolinVpsStack } from '../lib/pangolin-vps-stack';
import { nasDnsSettings, pangolinVpsSettings } from '../lib/settings';

const app = new cdk.App();
new NasDnsStack(app, 'NasDnsStack', nasDnsSettings);
new PangolinVpsStack(app, 'PangolinVpsStack', pangolinVpsSettings);
