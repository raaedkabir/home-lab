import * as fs from 'fs';
import * as path from 'path';
import * as cdk from 'aws-cdk-lib/core';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as route53 from 'aws-cdk-lib/aws-route53';
import { normalizeName } from './dns-names';

export interface PangolinVpsStackProps extends cdk.StackProps {
  readonly zoneName: string;
  readonly parentZone: route53.HostedZoneAttributes;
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

    const defaultUser = 'ubuntu'

    const defaultVpc = ec2.Vpc.fromLookup(
      this,
      "DefaultVpc",
      {
        isDefault: true
      }
    )

    const role = new iam.Role(this, 'Role', {
      assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com')
    });

    const securityGroup = new ec2.SecurityGroup(this, 'SecurityGroup',
      {
        vpc: defaultVpc,
      }
    )

    securityGroup.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(22),
      "allow SSH access"
    )
    // Acknowledge the "Security group allows 0.0.0.0/0 access to sensitive port 22" validation warning
    cdk.Validations.of(securityGroup).acknowledge({
      id: 'CloudFormation-Validate::W2508',
      reason: 'SSH only accepts key-based login',
    })
    securityGroup.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(80),
      "allow HTTP"
    )
    securityGroup.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(443),
      "allow HTTPS"
    )
    securityGroup.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.udp(51820),
      "allow Pangolin site tunnels"
    )
    securityGroup.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.udp(21820),
      "allow Pangolin client tunnels"
    )
    securityGroup.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.icmpPing(),
      "allow ping"
    )

    // Generate the key pair in pangolin-vps/ (see pangolin-vps/README.md)
    const keyPair = new ec2.KeyPair(this, 'KeyPair', {
      publicKeyMaterial: fs.readFileSync(path.join(__dirname, '..', 'pangolin-vps', 'my-key-pair.pub'), { encoding: 'utf-8' })
    })

    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      '# Add swap since Pangolin recommends at least 2GB of RAM - https://docs.pangolin.net/self-host/choosing-a-vps',
      '# Swap file commands explained - https://l422y.com/blog/add-swap-on-aws-ec2-instances',
      'fallocate -l 2G /swapfile',
      'chmod 600 /swapfile',
      'mkswap /swapfile',
      'swapon /swapfile',
      "echo '/swapfile none swap sw 0 0' >> /etc/fstab",
      '# Download the latest Pangolin installer - https://docs.pangolin.net/self-host/quick-install',
      `cd /home/${defaultUser}`,
      'curl -fsSL https://static.pangolin.net/get-installer.sh | bash',
    );

    const instance = new ec2.Instance(
      this,
      "Instance",
      {
        vpc: defaultVpc,
        role,
        securityGroup,
        keyPair,
        userData,
        // The AMI ID is cached in cdk.context.json so a new Ubuntu release doesn't replace the instance
        machineImage: ec2.MachineImage.fromSsmParameter(
          // How this SSM parameter path is built - https://ubuntu.com/aws/docs/aws-how-to/instances/find-ubuntu-images/
          '/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id',
          { cachedInContext: true },
        ),
        instanceType: ec2.InstanceType.of(ec2.InstanceClass.T3, ec2.InstanceSize.MICRO),
        creditSpecification: ec2.CpuCredits.STANDARD,
        blockDevices: [
          {
            deviceName: '/dev/sda1',
            volume: ec2.BlockDeviceVolume.ebs(20, {
              volumeType: ec2.EbsDeviceVolumeType.GP3,
              encrypted: true,
            }),
          },
        ],
      }
    )

    // Static IP so the DNS records stay valid if the instance is stopped and started
    const eip = new ec2.CfnEIP(this, 'Eip', {
      domain: 'vpc',
      instanceId: instance.instanceId,
    })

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

    // Send the zone name and all other names in it to the Elastic IP
    new route53.ARecord(this, 'ApexRecord', {
      zone,
      recordName: zoneName,
      target: route53.RecordTarget.fromValues(eip.attrPublicIp),
      ttl: cdk.Duration.minutes(5),
    });
    new route53.ARecord(this, 'WildcardRecord', {
      zone,
      recordName: `*.${zoneName}`,
      target: route53.RecordTarget.fromValues(eip.attrPublicIp),
      ttl: cdk.Duration.minutes(5),
    });

    new cdk.CfnOutput(this, 'EC2-Instance-Ip-Address', {
      value: eip.attrPublicIp
    })
    new cdk.CfnOutput(this, 'SSH-Command', {
      value: `ssh -i my-key-pair ${defaultUser}@${eip.attrPublicIp}`
    })
  }
}
