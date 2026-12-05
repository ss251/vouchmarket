// Applies a service settings file (deploy/railway/service.json for vouch-api by default, or
// deploy/railway/indexer/service.json for vouch-indexer) to its service on Railway, after checking that
// the project belongs to the owner's own workspace. Idempotent; prints the settings Railway holds afterwards.
//
//   bun deploy/railway/configure.ts [deploy/railway/indexer/service.json]
//
// The token comes from RAILWAY_API_TOKEN, or else from the Railway CLI's login (~/.railway/config.json).
// It is never printed.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const settings = JSON.parse(readFileSync(process.argv[2] ? resolve(process.argv[2]) : join(import.meta.dir, "service.json"), "utf8")) as {
  workspaceId: string;
  workspaceName: string;
  projectId: string;
  service: string;
  environment: string;
  instance: Record<string, unknown>;
};

const token = process.env.RAILWAY_API_TOKEN ?? (JSON.parse(readFileSync(join(homedir(), ".railway", "config.json"), "utf8")) as { user: { token: string } }).user.token;

async function gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await fetch("https://backboard.railway.com/graphql/v2", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (!res.ok || body.errors?.length || !body.data) throw new Error(`Railway API: ${body.errors?.map((e) => e.message).join("; ") ?? res.status}`);
  return body.data;
}

type Edges<T> = { edges: { node: T }[] };
const { project } = await gql<{ project: { name: string; workspaceId: string; services: Edges<{ id: string; name: string }>; environments: Edges<{ id: string; name: string }> } }>(
  "query($id: String!) { project(id: $id) { name workspaceId services { edges { node { id name } } } environments { edges { node { id name } } } } }",
  { id: settings.projectId },
);
if (project.workspaceId !== settings.workspaceId) throw new Error(`Project ${project.name} is in workspace ${project.workspaceId}, not ${settings.workspaceName} (${settings.workspaceId}). Refusing.`);
const serviceId = project.services.edges.find((e) => e.node.name === settings.service)?.node.id;
const environmentId = project.environments.edges.find((e) => e.node.name === settings.environment)?.node.id;
if (!serviceId || !environmentId) throw new Error(`No service ${settings.service} in environment ${settings.environment} of ${project.name}.`);

await gql("mutation($s: String!, $e: String!, $i: ServiceInstanceUpdateInput!) { serviceInstanceUpdate(serviceId: $s, environmentId: $e, input: $i) }", { s: serviceId, e: environmentId, i: settings.instance });
const { serviceInstance } = await gql<{ serviceInstance: Record<string, unknown> }>(
  `query($s: String!, $e: String!) { serviceInstance(serviceId: $s, environmentId: $e) { ${Object.keys(settings.instance).join(" ")} } }`,
  { s: serviceId, e: environmentId },
);
console.log(`${settings.workspaceName} / ${project.name} / ${settings.service} (${settings.environment}):`, serviceInstance);
