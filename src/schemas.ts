/**
 * Input schemas shared by the FluxOS tools (flux_*) and the Flux Cloud API
 * tools (cloud_*): the friendly description of an app that buildSpecification
 * (src/spec.ts) turns into a v8 document; flux-spec judges the result.
 */

import { z } from 'zod';

export const SimpleComponentSchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  image: z.string().describe('Docker image with an explicit tag.'),
  ports: z
    .array(
      z.object({
        containerPort: z.number().int(),
        port: z
          .number()
          .int()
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
  cpu: z.number().describe('Cores.'),
  ram: z.number().int().describe('MB.'),
  hdd: z.number().int().describe('GB.'),
  repoauth: z.string().optional(),
});

export const SimpleAppSchema = z.object({
  name: z.string().describe('Unique app name.'),
  description: z.string().optional(),
  components: z.array(SimpleComponentSchema),
  instances: z.number().int().optional().describe('Copies on distinct nodes. Default 3.'),
  months: z.number().optional().describe('Term in network months. Default 1.'),
  expireBlocks: z.number().int().optional().describe('Exact term in blocks; overrides months.'),
  contacts: z.array(z.string()).optional(),
  geolocation: z.array(z.string()).optional(),
  nodes: z.array(z.string()).optional(),
  staticip: z.boolean().optional(),
});
