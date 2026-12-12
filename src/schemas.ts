/**
 * Input schemas shared by the FluxOS tools (flux_*) and the Flux Cloud API
 * tools (cloud_*): the friendly description of an app that buildSpecification
 * turns into a v8 specification.
 */

import { z } from 'zod';

export const SimpleComponentSchema = z.object({
  name: z.string().max(63).optional(),
  description: z.string().max(256).optional(),
  image: z.string().describe('Docker image with an explicit tag.'),
  ports: z
    .array(
      z.object({
        containerPort: z.number().int().min(1).max(65535),
        port: z
          .number()
          .int()
          .min(1)
          .max(65535)
          .optional()
          .describe('Public port; auto-picked from 31000-39999 when omitted.'),
        domain: z.string().optional(),
      }),
    )
    .optional(),
  env: z.union([z.record(z.string(), z.string()), z.array(z.string())]).optional(),
  commands: z.array(z.string()).optional(),
  dataPath: z
    .string()
    .optional()
    .describe('Path inside the container to persist. Default "/data".'),
  replicateData: z
    .boolean()
    .optional()
    .describe('Replicate the data path across instances. Default true.'),
  cpu: z.number().describe('Cores, 0.1 to 15 in 0.1 steps.'),
  ram: z.number().int().describe('MB, multiple of 100.'),
  hdd: z.number().int().describe('GB.'),
  repoauth: z.string().optional(),
});

export const SimpleAppSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(63)
    .describe(
      'Unique app name: letters, digits, inner hyphens. Not starting with "flux" or "zel".',
    ),
  description: z.string().max(256).optional(),
  components: z.array(SimpleComponentSchema).min(1).max(10),
  instances: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Copies on distinct nodes. Default 3.'),
  months: z
    .number()
    .positive()
    .max(12)
    .optional()
    .describe('Term in network months (88000 blocks each). Default 1.'),
  expireBlocks: z
    .number()
    .int()
    .min(1)
    .max(1056000)
    .optional()
    .describe('Exact term in blocks; overrides months.'),
  contacts: z.array(z.string()).max(5).optional(),
  geolocation: z.array(z.string()).max(10).optional(),
  nodes: z.array(z.string()).optional(),
  staticip: z.boolean().optional(),
});
