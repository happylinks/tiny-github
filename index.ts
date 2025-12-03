#!/usr/bin/env bun

const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.error("Error: GITHUB_TOKEN environment variable is required");
  process.exit(1);
}

const command = process.argv[2];

if (!command) {
  console.error("Usage: tgh <command> [args]");
  console.error("");
  console.error("Commands:");
  console.error("  markFileAsViewed <file|folder>  Mark file(s) as viewed in current PR");
  console.error("");
  console.error("Environment variables:");
  console.error("  GITHUB_TOKEN - Your GitHub personal access token (required)");
  process.exit(1);
}

async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });

  const json = await response.json();
  if (json.errors) {
    throw new Error(json.errors.map((e: { message: string }) => e.message).join(", "));
  }
  return json.data;
}

async function exec(cmd: string[]): Promise<string> {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const output = await new Response(proc.stdout).text();
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const stderr = await new Response(proc.stderr).text();
    throw new Error(`Command failed: ${cmd.join(" ")}\n${stderr}`);
  }
  return output.trim();
}

async function getCurrentBranch(): Promise<string> {
  return exec(["git", "rev-parse", "--abbrev-ref", "HEAD"]);
}

async function getRepoInfo(): Promise<{ owner: string; repo: string }> {
  const remote = await exec(["git", "remote", "get-url", "origin"]);
  const match = remote.match(/github\.com[:/]([^/]+)\/([^/.]+)/);
  if (!match) throw new Error("Could not parse GitHub repo from remote URL");
  return { owner: match[1], repo: match[2] };
}

async function getPullRequestId(owner: string, repo: string, branch: string): Promise<string> {
  const query = `
    query($owner: String!, $repo: String!, $headRef: String!) {
      repository(owner: $owner, name: $repo) {
        pullRequests(headRefName: $headRef, first: 1, states: OPEN) {
          nodes {
            id
            number
          }
        }
      }
    }
  `;

  const data = await graphql<{
    repository: {
      pullRequests: {
        nodes: { id: string; number: number }[];
      };
    };
  }>(query, { owner, repo, headRef: branch });

  const pr = data.repository.pullRequests.nodes[0];
  if (!pr) throw new Error(`No open PR found for branch: ${branch}`);
  return pr.id;
}

async function getChangedFiles(owner: string, repo: string, prNumber: number): Promise<string[]> {
  const response = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.v3+json",
      },
    }
  );
  const files = (await response.json()) as { filename: string }[];
  return files.map((f) => f.filename);
}

async function markFileAsViewed(prId: string, path: string): Promise<void> {
  const mutation = `
    mutation($input: MarkFileAsViewedInput!) {
      markFileAsViewed(input: $input) {
        pullRequest {
          id
        }
      }
    }
  `;

  await graphql(mutation, { input: { pullRequestId: prId, path } });
}

async function handleMarkFileAsViewed() {
  const pathArg = process.argv[3];
  if (!pathArg) {
    console.error("Usage: tgh markFileAsViewed <file|folder>");
    process.exit(1);
  }

  const branch = await getCurrentBranch();
  const { owner, repo } = await getRepoInfo();

  const query = `
    query($owner: String!, $repo: String!, $headRef: String!) {
      repository(owner: $owner, name: $repo) {
        pullRequests(headRefName: $headRef, first: 1, states: OPEN) {
          nodes {
            id
            number
          }
        }
      }
    }
  `;

  const data = await graphql<{
    repository: {
      pullRequests: {
        nodes: { id: string; number: number }[];
      };
    };
  }>(query, { owner, repo, headRef: branch });

  const pr = data.repository.pullRequests.nodes[0];
  if (!pr) {
    console.error(`No open PR found for branch: ${branch}`);
    process.exit(1);
  }

  const changedFiles = await getChangedFiles(owner, repo, pr.number);

  const isFolder = pathArg.endsWith("/") || !pathArg.includes(".");
  const matchingFiles = changedFiles.filter((f) =>
    isFolder ? f.startsWith(pathArg.replace(/\/$/, "")) : f === pathArg
  );

  if (matchingFiles.length === 0) {
    console.error(`No changed files match: ${pathArg}`);
    console.error("Changed files in this PR:");
    changedFiles.forEach((f) => console.error(`  ${f}`));
    process.exit(1);
  }

  for (const file of matchingFiles) {
    await markFileAsViewed(pr.id, file);
    console.log(`✓ ${file}`);
  }
}

switch (command) {
  case "markFileAsViewed":
    await handleMarkFileAsViewed();
    break;
  default:
    console.error(`Unknown command: ${command}`);
    process.exit(1);
}
