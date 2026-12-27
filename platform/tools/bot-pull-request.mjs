#!/usr/bin/env node
// Opens a draft pull request, or marks one ready for review, for .github/workflows/bot-pull-request.yml.
// Every field of the request is untrusted: it is only ever sent to the GitHub API as data, never to a shell.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

export const BOT_LOGIN = 'ai-contributor-helper[bot]';
const API_URL = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const TITLE_LIMIT_CHARACTERS = 256;
const MARK_READY_MUTATION = `mutation ($pullRequestId: ID!) {
  markPullRequestReadyForReview(input: {pullRequestId: $pullRequestId}) {
    pullRequest { isDraft }
  }
}`;

// Returns a function that sends one API call and returns its JSON. It throws on any refusal, with GitHub's reason.
export function createGitHubClient(token, fetchResponse = fetch) {
  return async function callGitHub(method, path, body) {
    const response = await fetchResponse(`${API_URL}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': API_VERSION
      },
      body: body && JSON.stringify(body)
    });
    const answer = await response.text();
    if (!response.ok) throw new Error(`GitHub refused ${method} ${path}: HTTP ${response.status} ${answer}`);
    return JSON.parse(answer);
  };
}

function requireText(name, value) {
  if (!value?.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

function requireTitle(value) {
  const title = requireText('title', value);
  if (/[\r\n]/.test(title)) throw new Error('title must be one line');
  if (title.length > TITLE_LIMIT_CHARACTERS) {
    throw new Error(`title has ${title.length} characters, over the limit of ${TITLE_LIMIT_CHARACTERS}`);
  }
  return title;
}

function requirePullRequestNumber(value) {
  const number = requireText('pull_request', value);
  if (!/^[1-9]\d*$/.test(number)) throw new Error(`pull_request must be a number, got ${JSON.stringify(number)}`);
  return number;
}

// Asking GitHub is the whole name check: a value that is not a branch here, such as another fork's `owner:branch`,
// finds nothing. The returned name must match, because GitHub redirects a renamed branch to its new name.
async function requireBranch(callGitHub, repository, input, value) {
  const branch = requireText(input, value);
  const notFound = `${input} ${JSON.stringify(branch)} is not a branch of ${repository}; push it first`;
  let found;
  try {
    found = await callGitHub('GET', `/repos/${repository}/branches/${encodeURIComponent(branch)}`);
  } catch (error) {
    if (!error.message.includes('HTTP 404')) throw error;
    throw new Error(notFound, {cause: error});
  }
  if (found.name !== branch) throw new Error(notFound);
  return branch;
}

// Opens the draft and returns what happened. A repeated request returns the pull request the bot already opened.
export async function openPullRequest(callGitHub, {repository, isWriting, request}) {
  const title = requireTitle(request.title);
  const body = requireText('body', request.body);
  const branch = await requireBranch(callGitHub, repository, 'branch', request.branch);
  const base = await requireBranch(callGitHub, repository, 'base', request.base);
  if (branch === base) throw new Error('branch and base must differ');

  const [owner] = repository.split('/');
  const query = new URLSearchParams({state: 'open', head: `${owner}:${branch}`, base});
  const [openAlready] = await callGitHub('GET', `/repos/${repository}/pulls?${query}`);
  if (openAlready && openAlready.user.login !== BOT_LOGIN) {
    throw new Error(`${openAlready.html_url} is open for this branch, and its author cannot be changed`);
  }
  if (openAlready) return `Already open, left unchanged: ${openAlready.html_url}`;

  const direction = `${JSON.stringify(branch)} into ${JSON.stringify(base)}`;
  if (!isWriting) return `Checks passed. A real run would open a draft pull request from ${direction}.`;
  const created = await callGitHub('POST', `/repos/${repository}/pulls`, {title, body, head: branch, base, draft: true});
  return `Opened a draft pull request from ${direction}: ${created.html_url}`;
}

// Marks the bot's own draft ready for review and returns what happened. Whether it is ready is the caller's judgement.
export async function markPullRequestReady(callGitHub, {repository, isWriting, request}) {
  const number = requirePullRequestNumber(request.pullRequest);
  const pullRequest = await callGitHub('GET', `/repos/${repository}/pulls/${number}`);
  if (pullRequest.state !== 'open') throw new Error(`#${number} is not open`);
  if (pullRequest.user.login !== BOT_LOGIN) {
    throw new Error(`#${number} was opened by ${pullRequest.user.login}; only the bot's own pull requests are changed`);
  }
  if (!pullRequest.draft) return `Already ready for review: ${pullRequest.html_url}`;
  if (!isWriting) return `Checks passed. A real run would mark ${pullRequest.html_url} ready for review.`;

  // REST has no call for this. GraphQL reports a refusal inside a successful response.
  const answer = await callGitHub('POST', '/graphql', {
    query: MARK_READY_MUTATION,
    variables: {pullRequestId: pullRequest.node_id}
  });
  const isReady = answer.data?.markPullRequestReadyForReview?.pullRequest?.isDraft === false;
  if (!isReady) throw new Error(`GitHub did not mark #${number} ready: ${JSON.stringify(answer.errors ?? answer)}`);
  return `Marked ready for review: ${pullRequest.html_url}`;
}

const OPERATIONS = {open: openPullRequest, ready: markPullRequestReady};

// Runs the requested operation. Anything but an explicit 'true' in CHANGES_PULL_REQUESTS only checks the request.
export async function runRequest(environment, callGitHub) {
  if (!Object.hasOwn(OPERATIONS, environment.OPERATION)) {
    throw new Error(`operation must be one of ${Object.keys(OPERATIONS).join(', ')}`);
  }
  return OPERATIONS[environment.OPERATION](callGitHub, {
    repository: environment.GH_REPO,
    isWriting: environment.CHANGES_PULL_REQUESTS === 'true',
    request: {
      branch: environment.BRANCH,
      base: environment.BASE,
      title: environment.TITLE,
      body: environment.BODY,
      pullRequest: environment.PULL_REQUEST
    }
  });
}

// Escapes text for a workflow command, so text from a request or from GitHub cannot start a command of its own.
export function errorAnnotation(message) {
  const escaped = message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  return `::error::${escaped}`;
}

async function main() {
  try {
    const outcome = await runRequest(process.env, createGitHubClient(process.env.GH_TOKEN));
    console.log(outcome);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${outcome}\n`);
  } catch (error) {
    console.log(errorAnnotation(error.message));
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
