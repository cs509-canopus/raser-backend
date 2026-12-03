#!/usr/bin/env node
import * as cdk from "aws-cdk-lib/core";
import { RaserStage } from "../lib/raser-stage";
import { DatabaseStack } from "../lib/database-stack";
import { NetworkStack } from "../lib/network-stack";

const app = new cdk.App();

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION,
};

// Stacks shared across all stages
new DatabaseStack(app, "DatabaseStack", { env });
new NetworkStack(app, "NetworkStack", {});

// Top-level shared environments
new RaserStage(app, "production", {});
new RaserStage(app, "staging", {});

// Developer stages
new RaserStage(app, "asuyer", {});
new RaserStage(app, "msegui", {});
new RaserStage(app, "kchang", {});
new RaserStage(app, "kgarg", {});
