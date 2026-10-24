import test from 'node:test';
import assert from 'node:assert/strict';
import { TYPERT } from '../../core/packages/settings/video-settings/lib/typert.host.js';
import remote from '../../core/packages/settings/video-settings/lib/typert.remote-client.js';

const descriptors = [TYPERT.invocations, remote.descriptors];
const status = () => ({ schemaVersion: 1, durableJobId: 'original-id', revision: 8, phase: 'DELIVERED', code: null,
  updatedAt: '2026-10-21T00:00:00.000Z', elapsedMs: 1000, queuePosition: null, taskIdKnown: true, canCancel: false,
  providerOutcome: 'SUCCEEDED', usage: { completionTokens: 123, totalTokens: 150 },
  usageCost: { schema_version: 'ark-usage-cost.v1', catalog_revision: 2026101501, catalog_sha256: 'a'.repeat(64),
    model: 'doubao-seedance-2-5-260628', resolution: '720p', input_video_ms: 1000, completion_tokens: '123',
    rate_micro_cny_per_million: '10000000', currency: 'CNY', amount_scale: 1000000, amount_units: '1230',
    rounding: 'CEILING_MICRO_CNY', basis: 'USAGE_AT_FROZEN_RATE', scope: 'VIDEO_TOKENS_ONLY', provider_bill: 'UNKNOWN' },
  recovery: { schemaVersion: 1, round: 1, roundStart: 0, failures: [], reason: null, providerTaskId: 'original-id',
    localTaskId: 'local-id', workId: 'work-id', version: 'V1', sendFact: 'ACCEPTED' }, providerBill: 'UNKNOWN', memberCharge: 'UNKNOWN' });
const response = value => ({ ok: true, action: 'readGeneration', ownerKey: 'a'.repeat(64), ownerEpoch: 'epoch',
  result: { workId: 'work-id', version: 1, durableJobId: value.durableJobId, generation: { status: value } } });

test('both native wire descriptors retain generation usage and reject mismatched cost/recovery/private fields', () => {
  for (const rows of descriptors) {
    const codec = rows.find(row => row.method === 'works').result.create();
    assert.deepEqual(codec.parse(response(status())), response(status()));
    for (const mutate of [value => value.usageCost.amount_units = '0', value => value.recovery.roundStart = 1,
      value => value.usageCost.privatePath = 'private', value => value.usage.totalTokens = 122,
      value => value.usageCost.completion_tokens = '124', value => value.providerBill = 'PAID']) {
      const value = status(); mutate(value); assert.equal(codec.safeParse(response(value)).success, false);
    }
  }
});

test('native call boundary rejects fractional concurrency, invalid policies, malformed traces and unknown fields', () => {
  for (const rows of descriptors) {
    const method = rows.find(row => row.method === 'call');
    const codec = method.parameters[0].codec.create();
    const valid = { action: 'saveGenerationConcurrency', ownerEpoch: 'epoch', expectedRevision: 'a'.repeat(64), maxConcurrent: 2 };
    assert.deepEqual(codec.parse(valid), valid);
    for (const value of [{ ...valid, maxConcurrent: 1.5 }, { ...valid, unexpected: true },
      { action: 'readIdentity', traceId: 'invalid' },
      { action: 'saveCostPolicy', ownerEpoch: 'epoch', expectedRevision: 'a'.repeat(64),
        policy: { mode: 'threshold', currency: 'CNY', amount_scale: 1000000, max_amount_units: null } }]) {
      assert.equal(codec.safeParse(value).success, false, JSON.stringify(value));
    }
  }
});

test('dialogue plans retain reviewed text and enforce unique corrections and contiguous sentences', () => {
  const valid = { action: 'render', ownerEpoch: 'epoch', task: { sessionId: 'session', taskId: 'task' },
    targets: [{ kind: 'editing' }], content: {}, source: { sourceId: 'source' },
    selectionPlan: { attemptId: 'attempt', transcriptSha256: 'a'.repeat(64), ranges: [{ startSeconds: 0, endSeconds: 2 }], reason: 'reviewed',
      dialogue: { task: { sessionId: 'session', taskId: 'task' }, operationId: 'operation', sourceSha256: 'b'.repeat(64), wavSha256: 'c'.repeat(64),
        coordinateSystem: 'SOURCE_WAV_ABSOLUTE_SECONDS', corrections: [{ wordIndex: 0, originalText: '旧', text: '新', evidence: { kind: 'USER_CONFIRMED', note: 'confirmed' } }],
        sentences: [{ firstWordIndex: 0, lastWordIndex: 1 }, { firstWordIndex: 2, lastWordIndex: 3 }] } } };
  for (const rows of descriptors) {
    const codec = rows.find(row => row.method === 'call').parameters[0].codec.create();
    assert.deepEqual(codec.parse(valid), valid);
    for (const mutate of [p => p.corrections.push(structuredClone(p.corrections[0])), p => p.sentences[1].firstWordIndex = 3,
      p => p.sentences[0].lastWordIndex = -1, p => p.corrections[0].privatePath = 'private']) {
      const invalid = structuredClone(valid); mutate(invalid.selectionPlan.dialogue);
      assert.equal(codec.safeParse(invalid).success, false);
    }
  }
});

// R68 precise read-only readiness contract; synthetic producer-shape fixtures only.
const mediaReadinessFixtures = {
  "missingBinding": {
    "schemaVersion": 1,
    "state": "UNAVAILABLE",
    "platform": {
      "installation": {
        "state": "UNKNOWN"
      },
      "asr": {
        "state": "UNKNOWN"
      }
    },
    "dependencies": {
      "state": "UNAVAILABLE",
      "code": "MEDIA_READINESS_UNAVAILABLE"
    },
    "directories": [],
    "disk": {
      "state": "UNKNOWN",
      "code": "MEDIA_READINESS_UNAVAILABLE"
    }
  },
  "readyBelowTarget": {
    "schemaVersion": 1,
    "state": "READY",
    "platform": {
      "installation": {
        "minimumMacOS": 13,
        "state": "READY",
        "code": null
      },
      "asr": {
        "minimumMacOS": 14,
        "state": "READY",
        "code": null
      }
    },
    "dependencies": {
      "state": "READY",
      "code": null,
      "verification": "PINNED_FILES_ONLY_INFERENCE_NOT_RUN"
    },
    "directories": [
      {
        "role": "materials",
        "path": "/fixture/materials",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "1",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "output",
        "path": "/fixture/output",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "2",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "storage",
        "path": "/fixture/storage",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "3",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      }
    ],
    "disk": {
      "state": "READY",
      "targetFreeBytes": 100000000000,
      "targetMet": false,
      "volumes": [
        {
          "device": "16777234",
          "estimatedBytes": "0",
          "freeBytes": "67108864",
          "requiredFreeBytes": "67108864",
          "paths": [
            {
              "path": "/fixture/output",
              "inode": "2",
              "role": "output",
              "estimatedBytes": "0"
            },
            {
              "path": "/fixture/storage",
              "inode": "3",
              "role": "storage",
              "estimatedBytes": "0"
            }
          ]
        }
      ],
      "code": null,
      "scope": "SETUP_HEADROOM_ONLY_TASK_REQUIRED_BYTES_CHECKED_BEFORE_WRITE"
    }
  },
  "readyTwoVolumes": {
    "schemaVersion": 1,
    "state": "READY",
    "platform": {
      "installation": {
        "minimumMacOS": 13,
        "state": "READY",
        "code": null
      },
      "asr": {
        "minimumMacOS": 14,
        "state": "READY",
        "code": null
      }
    },
    "dependencies": {
      "state": "READY",
      "code": null,
      "verification": "PINNED_FILES_ONLY_INFERENCE_NOT_RUN"
    },
    "directories": [
      {
        "role": "materials",
        "path": "/fixture/materials",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "1",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "output",
        "path": "/fixture/output",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "2",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "storage",
        "path": "/fixture/storage",
        "state": "READY",
        "code": null,
        "device": "16777235",
        "inode": "3",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      }
    ],
    "disk": {
      "state": "READY",
      "targetFreeBytes": 100000000000,
      "targetMet": true,
      "volumes": [
        {
          "device": "16777234",
          "estimatedBytes": "0",
          "freeBytes": "900719925474099312345",
          "requiredFreeBytes": "67108864",
          "paths": [
            {
              "path": "/fixture/output",
              "inode": "2",
              "role": "output",
              "estimatedBytes": "0"
            }
          ]
        },
        {
          "device": "16777235",
          "estimatedBytes": "0",
          "freeBytes": "100000000000",
          "requiredFreeBytes": "67108864",
          "paths": [
            {
              "path": "/fixture/storage",
              "inode": "3",
              "role": "storage",
              "estimatedBytes": "0"
            }
          ]
        }
      ],
      "code": null,
      "scope": "SETUP_HEADROOM_ONLY_TASK_REQUIRED_BYTES_CHECKED_BEFORE_WRITE"
    }
  },
  "macos13Unset": {
    "schemaVersion": 1,
    "state": "UNAVAILABLE",
    "platform": {
      "installation": {
        "minimumMacOS": 13,
        "state": "READY",
        "code": null
      },
      "asr": {
        "minimumMacOS": 14,
        "state": "UNAVAILABLE",
        "code": "ASR_MACOS_14_REQUIRED"
      }
    },
    "dependencies": {
      "state": "UNAVAILABLE",
      "code": "ASR_MACOS_14_REQUIRED",
      "verification": "NOT_RUN"
    },
    "directories": [
      {
        "role": "materials",
        "path": null,
        "state": "NOT_CONFIGURED",
        "code": "MEDIA_DIRECTORY_NOT_CONFIGURED"
      },
      {
        "role": "output",
        "path": null,
        "state": "NOT_CONFIGURED",
        "code": "MEDIA_DIRECTORY_NOT_CONFIGURED"
      },
      {
        "role": "storage",
        "path": null,
        "state": "NOT_CONFIGURED",
        "code": "MEDIA_DIRECTORY_NOT_CONFIGURED"
      }
    ],
    "disk": {
      "state": "UNAVAILABLE",
      "targetFreeBytes": 100000000000,
      "volumes": [],
      "code": "MEDIA_DIRECTORY_NOT_CONFIGURED"
    }
  },
  "failedDependencies": {
    "schemaVersion": 1,
    "state": "UNAVAILABLE",
    "platform": {
      "installation": {
        "minimumMacOS": 13,
        "state": "READY",
        "code": null
      },
      "asr": {
        "minimumMacOS": 14,
        "state": "READY",
        "code": null
      }
    },
    "dependencies": {
      "state": "UNAVAILABLE",
      "code": "RESOURCE_CHANGED",
      "verification": "FAILED"
    },
    "directories": [
      {
        "role": "materials",
        "path": "/fixture/materials",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "1",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "output",
        "path": "/fixture/output",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "2",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "storage",
        "path": "/fixture/storage",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "3",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      }
    ],
    "disk": {
      "state": "READY",
      "targetFreeBytes": 100000000000,
      "targetMet": false,
      "volumes": [
        {
          "device": "16777234",
          "estimatedBytes": "0",
          "freeBytes": "67108864",
          "requiredFreeBytes": "67108864",
          "paths": [
            {
              "path": "/fixture/output",
              "inode": "2",
              "role": "output",
              "estimatedBytes": "0"
            },
            {
              "path": "/fixture/storage",
              "inode": "3",
              "role": "storage",
              "estimatedBytes": "0"
            }
          ]
        }
      ],
      "code": null,
      "scope": "SETUP_HEADROOM_ONLY_TASK_REQUIRED_BYTES_CHECKED_BEFORE_WRITE"
    }
  },
  "failedDisk": {
    "schemaVersion": 1,
    "state": "UNAVAILABLE",
    "platform": {
      "installation": {
        "minimumMacOS": 13,
        "state": "READY",
        "code": null
      },
      "asr": {
        "minimumMacOS": 14,
        "state": "READY",
        "code": null
      }
    },
    "dependencies": {
      "state": "READY",
      "code": null,
      "verification": "PINNED_FILES_ONLY_INFERENCE_NOT_RUN"
    },
    "directories": [
      {
        "role": "materials",
        "path": "/fixture/materials",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "1",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "output",
        "path": "/fixture/output",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "2",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "storage",
        "path": "/fixture/storage",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "3",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      }
    ],
    "disk": {
      "state": "UNAVAILABLE",
      "targetFreeBytes": 100000000000,
      "volumes": [
        {
          "device": "16777234",
          "estimatedBytes": "0",
          "freeBytes": "0",
          "requiredFreeBytes": "67108864",
          "paths": [
            {
              "path": "/fixture/output",
              "inode": "2",
              "role": "output",
              "estimatedBytes": "0"
            },
            {
              "path": "/fixture/storage",
              "inode": "3",
              "role": "storage",
              "estimatedBytes": "0"
            }
          ]
        }
      ],
      "code": "EDIT_DISK_SPACE_LOW"
    }
  },
  "diskCheckFailure": {
    "schemaVersion": 1,
    "state": "UNAVAILABLE",
    "platform": {
      "installation": {
        "minimumMacOS": 13,
        "state": "READY",
        "code": null
      },
      "asr": {
        "minimumMacOS": 14,
        "state": "READY",
        "code": null
      }
    },
    "dependencies": {
      "state": "READY",
      "code": null,
      "verification": "PINNED_FILES_ONLY_INFERENCE_NOT_RUN"
    },
    "directories": [
      {
        "role": "materials",
        "path": "/fixture/materials",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "1",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "output",
        "path": "/fixture/output",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "2",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "storage",
        "path": "/fixture/storage",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "3",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      }
    ],
    "disk": {
      "state": "UNAVAILABLE",
      "targetFreeBytes": 100000000000,
      "volumes": [],
      "code": "EDIT_DISK_SPACE_CHECK_FAILED"
    }
  },
  "unavailableDirectory": {
    "schemaVersion": 1,
    "state": "UNAVAILABLE",
    "platform": {
      "installation": {
        "minimumMacOS": 13,
        "state": "READY",
        "code": null
      },
      "asr": {
        "minimumMacOS": 14,
        "state": "READY",
        "code": null
      }
    },
    "dependencies": {
      "state": "READY",
      "code": null,
      "verification": "PINNED_FILES_ONLY_INFERENCE_NOT_RUN"
    },
    "directories": [
      {
        "role": "materials",
        "path": "/fixture/materials",
        "state": "UNAVAILABLE",
        "code": "MEDIA_DIRECTORY_CHANGED"
      },
      {
        "role": "output",
        "path": "/fixture/output",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "2",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      },
      {
        "role": "storage",
        "path": "/fixture/storage",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "3",
        "permissionCheck": "ACCESS_AND_DIRECTORY_READ"
      }
    ],
    "disk": {
      "state": "READY",
      "targetFreeBytes": 100000000000,
      "targetMet": false,
      "volumes": [
        {
          "device": "16777234",
          "estimatedBytes": "0",
          "freeBytes": "67108864",
          "requiredFreeBytes": "67108864",
          "paths": [
            {
              "path": "/fixture/output",
              "inode": "2",
              "role": "output",
              "estimatedBytes": "0"
            },
            {
              "path": "/fixture/storage",
              "inode": "3",
              "role": "storage",
              "estimatedBytes": "0"
            }
          ]
        }
      ],
      "code": null,
      "scope": "SETUP_HEADROOM_ONLY_TASK_REQUIRED_BYTES_CHECKED_BEFORE_WRITE"
    }
  }
};
const mediaReadinessInvalid = [
  {
    "id": "empty-test-double",
    "fixture": "missingBinding",
    "patch": {
      "path": "",
      "value": {
        "schemaVersion": 1,
        "state": "UNAVAILABLE",
        "platform": {},
        "dependencies": {},
        "directories": [],
        "disk": {}
      }
    },
    "typeReject": true
  },
  {
    "id": "unknown-binding-ready",
    "fixture": "missingBinding",
    "patch": {
      "path": "/state",
      "value": "READY"
    },
    "typeReject": true
  },
  {
    "id": "invented-binding-verification",
    "fixture": "missingBinding",
    "patch": {
      "path": "/dependencies/verification",
      "value": "NOT_RUN"
    },
    "typeReject": true
  },
  {
    "id": "unknown-platform-field",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/platform/installation/privatePath",
      "value": "/private"
    },
    "typeReject": true
  },
  {
    "id": "wrong-macos-minimum",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/platform/installation/minimumMacOS",
      "value": 14
    },
    "typeReject": true
  },
  {
    "id": "ready-dependency-not-run",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/dependencies/verification",
      "value": "NOT_RUN"
    },
    "typeReject": true
  },
  {
    "id": "ready-directory-no-access-proof",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/directories/0",
      "value": {
        "role": "materials",
        "path": "/fixture/materials",
        "state": "READY",
        "code": null,
        "device": "16777234",
        "inode": "1"
      }
    },
    "typeReject": true
  },
  {
    "id": "unknown-directory-field",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/directories/0/extra",
      "value": true
    },
    "typeReject": true
  },
  {
    "id": "numeric-free-bytes",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/disk/volumes/0/freeBytes",
      "value": 9007199254740992
    },
    "typeReject": true
  },
  {
    "id": "fractional-byte-string",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/disk/volumes/0/freeBytes",
      "value": "1.5"
    },
    "typeReject": false
  },
  {
    "id": "negative-byte-string",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/disk/volumes/0/requiredFreeBytes",
      "value": "-1"
    },
    "typeReject": false
  },
  {
    "id": "unknown-volume-role",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/disk/volumes/0/paths/0/role",
      "value": "materials"
    },
    "typeReject": true
  },
  {
    "id": "unknown-nested-volume-field",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/disk/volumes/0/paths/0/privatePath",
      "value": "/private"
    },
    "typeReject": true
  },
  {
    "id": "wrong-disk-target",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/disk/targetFreeBytes",
      "value": 100
    },
    "typeReject": true
  },
  {
    "id": "ready-disk-no-target-met",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/disk",
      "value": {
        "state": "READY",
        "targetFreeBytes": 100000000000,
        "volumes": [
          {
            "device": "16777234",
            "estimatedBytes": "0",
            "freeBytes": "67108864",
            "requiredFreeBytes": "67108864",
            "paths": [
              {
                "path": "/fixture/output",
                "inode": "2",
                "role": "output",
                "estimatedBytes": "0"
              },
              {
                "path": "/fixture/storage",
                "inode": "3",
                "role": "storage",
                "estimatedBytes": "0"
              }
            ]
          }
        ],
        "code": null,
        "scope": "SETUP_HEADROOM_ONLY_TASK_REQUIRED_BYTES_CHECKED_BEFORE_WRITE"
      }
    },
    "typeReject": true
  },
  {
    "id": "unavailable-disk-fabricated-ready-proof",
    "fixture": "failedDisk",
    "patch": {
      "path": "/disk/targetMet",
      "value": true
    },
    "typeReject": true
  },
  {
    "id": "duplicate-directory-role",
    "fixture": "readyBelowTarget",
    "patch": {
      "path": "/directories/1/role",
      "value": "materials"
    },
    "typeReject": false
  },
  {
    "id": "ready-overall-with-failed-dependencies",
    "fixture": "failedDependencies",
    "patch": {
      "path": "/state",
      "value": "READY"
    },
    "typeReject": false
  }
];
const invalidMediaReadiness = entry => {
 if(entry.patch.path==='')return structuredClone(entry.patch.value);
 const value=structuredClone(mediaReadinessFixtures[entry.fixture]);
 const parts=entry.patch.path.split('/').slice(1),key=parts.pop();let node=value;
 for(const part of parts)node=node[part];node[key]=structuredClone(entry.patch.value);return value;
};
const mediaReadinessResponse = mediaReadiness => ({
 ok:true,ownerKey:'a'.repeat(64),ownerEpoch:'fixture-epoch',defaultsRevision:'c'.repeat(64),action:'readTaskDefaults',
 taskDefaults:{enabled:false,materials:{directory:null,permissionRef:null},output:{directory:null,permissionRef:null},accounts:[],
  budget:{currency:'CNY',amountScale:1000000,perTaskUnits:null,perDayUnits:null,perMonthUnits:null,timeZone:null},
  publication:{platforms:[],visibility:[]},roleRights:[],aiDisclosureAcknowledged:false,revision:'b'.repeat(64),revocationRevision:0},
 taskSetupOptions:{platforms:null,roles:null},mediaReadiness
});
test('R68 media readiness preserves checked, unavailable and missing-binding evidence on both wire faces', () => {
 for (const rows of descriptors) {
  const codec=rows.find(row=>row.method==='call').result.create();
  for (const [name,readiness] of Object.entries(mediaReadinessFixtures)) {
   const value=mediaReadinessResponse(readiness);assert.deepEqual(codec.parse(value),value,name);
  }
 }
});
test('R68 media readiness rejects malformed, contradictory and unknown nested evidence', async t => {
 for (const entry of mediaReadinessInvalid) await t.test(entry.id,()=>{
  for (const rows of descriptors) {
   const codec=rows.find(row=>row.method==='call').result.create();
   assert.equal(codec.safeParse(mediaReadinessResponse(invalidMediaReadiness(entry))).success,false,entry.id);
  }
 });
});

// UR30 original durable run through the existing report, not a second RPC.
const taskRunFixture = {
  "schema": "huizuo-task-run.v1",
  "id": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  "sentence": {
    "text": "用角色甲生成视频，不发布。",
    "humanMessageId": "fixture-human",
    "contentSha256": "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    "capturedAt": "2026-10-23T11:59:59.000Z"
  },
  "plan": {
    "source": "HOST_PIPELINES",
    "items": [
      {
        "id": "generate-1",
        "kind": "seedance",
        "settingsSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "dependsOn": [],
        "title": null,
        "roles": [
          "role-a"
        ],
        "generation": {
          "duration": 8,
          "ratio": "9:16"
        },
        "publication": {
          "platforms": [],
          "unsupported": []
        }
      }
    ]
  },
  "steps": [
    {
      "pipelineId": "generate-1",
      "callId": "fixture-call",
      "operationId": "fixture-operation",
      "stage": "execute",
      "tool": "ark_generation_execute",
      "state": "STARTED",
      "startedAt": "2026-10-23T12:00:00.000Z",
      "endedAt": null,
      "reasonCode": null
    }
  ],
  "result": {
    "status": "RUNNING",
    "items": [
      {
        "id": "generate-1",
        "kind": "generate",
        "dependsOn": [],
        "state": "UNKNOWN",
        "reasonCode": "SUBMISSION_UNCERTAIN",
        "workId": "fixture-work",
        "version": 1,
        "sourceRef": "fixture-source",
        "originalRequestId": "fixture-original-request",
        "platform": null,
        "url": null,
        "cost": {
          "amountUnits": null,
          "currency": "CNY",
          "amountScale": 1000000,
          "evidence": "UNKNOWN"
        },
        "adaptations": []
      }
    ],
    "stop": null
  },
  "time": {
    "startedAt": "2026-10-23T12:00:00.000Z",
    "updatedAt": "2026-10-23T12:00:00.500Z",
    "finishedAt": null,
    "elapsedMs": 500
  },
  "cost": {
    "amountUnits": null,
    "currency": "CNY",
    "amountScale": 1000000,
    "evidence": "UNKNOWN"
  },
  "failureReasons": [
    {
      "pipelineId": "generate-1",
      "callId": "fixture-call",
      "code": "SUBMISSION_UNCERTAIN",
      "message": null,
      "at": "2026-10-23T12:00:00.500Z"
    }
  ]
};
const taskRunDetail = {
  "ok": true,
  "ownerKey": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "ownerEpoch": "fixture-epoch",
  "action": "detail",
  "work": {
    "workId": "fixture-work",
    "displayId": "fixture-display",
    "title": "fixture",
    "createdAt": "2026-10-23T11:00:00.000Z",
    "updatedAt": null,
    "localDate": null,
    "timezoneOffsetMinutes": null,
    "sourceSessionId": "fixture-session",
    "sourceSessionAvailable": true,
    "currentVersion": 1,
    "availableVersion": null,
    "status": "RUNNING",
    "versions": [],
    "selectedVersion": 1,
    "snapshot": null,
    "identities": {},
    "readiness": {
      "state": "unknown",
      "checks": null,
      "reason": null
    },
    "progress": {
      "state": "RUNNING",
      "stage": null,
      "providerTaskId": null,
      "actions": []
    },
    "proofread": {
      "state": "unavailable",
      "master": null,
      "transcripts": [],
      "checks": [],
      "reason": null,
      "sourceSha256": null,
      "transcriptSha256s": [],
      "words": []
    },
    "publishing": {
      "state": "unknown",
      "items": [],
      "reason": null
    },
    "delivery": {
      "state": "unavailable",
      "artifacts": [],
      "reason": null
    },
    "diagnostics": {
      "state": "unavailable",
      "items": [],
      "reason": null
    },
    "record": null,
    "taskReport": {
      "schema": "huizuo-task-report.v1",
      "task": {
        "sessionId": "fixture-session",
        "taskId": "fixture-task"
      },
      "stopBinding": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      "status": "RUNNING",
      "defaultsRevision": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "items": [
        {
          "id": "generate-1",
          "kind": "generate",
          "dependsOn": [],
          "state": "UNKNOWN",
          "reasonCode": "SUBMISSION_UNCERTAIN",
          "workId": "fixture-work",
          "version": 1,
          "sourceRef": "fixture-source",
          "originalRequestId": "fixture-original-request",
          "platform": null,
          "url": null,
          "cost": {
            "amountUnits": null,
            "currency": "CNY",
            "amountScale": 1000000,
            "evidence": "UNKNOWN"
          },
          "adaptations": []
        }
      ],
      "stop": null
    }
  }
};
test('R68 run record survives both wire faces with legacy null, cold and unfinished states', () => {
 for(const rows of descriptors){
  const codec=rows.find(row=>row.method==='works').result.create();
  for(const mode of ['legacy','null','active','cold']){
   const value=structuredClone(taskRunDetail);
   if(mode==='null')value.work.taskReport.run=null;
   if(mode==='active'||mode==='cold')value.work.taskReport.run=structuredClone(taskRunFixture);
   if(mode==='cold')value.work.taskReport.stopBinding=null;
   assert.deepEqual(codec.parse(value),value,mode);
  }
 }
});
test('R68 run record is structured and rejects malformed or unknown nested data', async t => {
 const changes=[['schema',r=>r.schema='unknown'],['missing original run id',r=>delete r.id],
  ['missing native sentence time',r=>delete r.sentence.capturedAt],['untrusted sentence object',r=>r.sentence.text={}],
  ['unknown sentence field',r=>r.sentence.authorization='model-grant'],['invalid plan kind',r=>r.plan.items[0].kind='invented'],
  ['invalid steps',r=>r.steps='complete'],['invalid elapsed unit',r=>r.time.elapsedMs='500'],
  ['wrong cost scale',r=>r.cost.amountScale=100],['malformed reason',r=>r.failureReasons[0].message={}]];
 for(const [name,change] of changes)await t.test(name,()=>{
  for(const rows of descriptors){const value=structuredClone(taskRunDetail);value.work.taskReport.run=structuredClone(taskRunFixture);
   change(value.work.taskReport.run);assert.equal(rows.find(row=>row.method==='works').result.create().safeParse(value).success,false,name);}
 });
});

// R384 T5: original run evidence must reject unknown data at every nested level.
test('run evidence rejects extra fields through detail and stop result compositions', () => {
 const paths=['','sentence','plan','plan.items.0','plan.items.0.generation','steps.0','result','result.items.0','time','cost','failureReasons.0'];
 for(const rows of descriptors){
  const codec=rows.find(row=>row.method==='works').result.create();
  const valid=structuredClone(taskRunDetail);valid.work.taskReport.run=structuredClone(taskRunFixture);
  const validStop={ok:true,ownerKey:valid.ownerKey,ownerEpoch:valid.ownerEpoch,action:'stopTask',result:{workId:valid.work.workId,version:1,stopBinding:'e'.repeat(64),taskReport:valid.work.taskReport}};
  validStop.result.taskReport.status='STOPPED';validStop.result.taskReport.stopBinding=null;
  validStop.result.taskReport.stop={requestedAt:'2026-10-23T12:00:01.000Z',localBarrierAt:'2026-10-23T12:00:02.000Z',remoteAccepted:false};
  validStop.result.taskReport.run.result.status='STOPPED';validStop.result.taskReport.run.result.stop=structuredClone(validStop.result.taskReport.stop);
  assert.deepEqual(codec.parse(validStop),validStop);
  for(const path of paths){
   const run=structuredClone(taskRunFixture);
   const nested=path?path.split('.').reduce((v,k)=>v[k],run):run;
   assert.ok(nested, path); nested.unauthorizedEvidence='invented';
   const value=structuredClone(taskRunDetail);value.work.taskReport.run=run;
   assert.equal(codec.safeParse(value).success,false,`detail ${path}`);
   const stop=structuredClone(validStop);stop.result.taskReport.run=run;
   assert.equal(codec.safeParse(stop).success,false,`stop ${path}`);
  }
 }
});
