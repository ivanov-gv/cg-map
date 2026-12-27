import test from 'node:test';
import assert from 'node:assert/strict';
import {BOT_LOGIN, createGitHubClient, errorAnnotation, runRequest} from '../tools/bot-pull-request.mjs';

const repository = 'owner/project';
const openRequest = {
  GH_REPO: repository,
  CHANGES_PULL_REQUESTS: 'true',
  OPERATION: 'open',
  BRANCH: 'claude/topic',
  BASE: 'main',
  TITLE: 'A title',
  BODY: '# Change\n\nCloses #1.'
};
const readyRequest = {GH_REPO: repository, CHANGES_PULL_REQUESTS: 'true', OPERATION: 'ready', PULL_REQUEST: '7'};
const botDraft = {
  state: 'open',
  draft: true,
  node_id: 'PR_7',
  html_url: 'https://github.test/pull/7',
  user: {login: BOT_LOGIN}
};

// A GitHub API with the given branches and pull requests. It records every call that changes something.
function fakeGitHub({branches = ['main', 'claude/topic'], openPullRequests = [], pullRequest, graphqlAnswer} = {}) {
  const changes = [];
  async function callGitHub(method, path, body) {
    if (method === 'POST') changes.push({path, body});
    if (path === '/graphql') return graphqlAnswer;
    if (method === 'POST') return botDraft;
    if (path.includes('/pulls?')) return openPullRequests;
    if (path.includes('/pulls/')) return pullRequest;
    const branch = decodeURIComponent(path.split('/branches/')[1]);
    if (!branches.includes(branch)) throw new Error('GitHub refused: HTTP 404');
    return {name: branch};
  }
  return {callGitHub, changes};
}

test('open creates a draft and sends shell and workflow syntax unchanged, as data', async () => {
  const hostileText = '$(id) `id` ${{ secrets.KEY }} "; exit 1 #';
  const {callGitHub, changes} = fakeGitHub();
  const outcome = await runRequest({...openRequest, TITLE: hostileText, BODY: hostileText}, callGitHub);
  assert.deepEqual(changes, [
    {
      path: `/repos/${repository}/pulls`,
      body: {title: hostileText, body: hostileText, head: 'claude/topic', base: 'main', draft: true}
    }
  ]);
  assert.ok(outcome.includes(botDraft.html_url));
});

test('a repeated open returns the pull request the bot already opened', async () => {
  const {callGitHub, changes} = fakeGitHub({openPullRequests: [botDraft]});
  assert.match(await runRequest(openRequest, callGitHub), /Already open.*pull\/7/);
  assert.deepEqual(changes, []);
});

for (const [name, request, github, reason] of [
  ['an unknown operation', {...openRequest, OPERATION: 'toString'}, {}, /operation must be one of/],
  ['a missing body', {...openRequest, BODY: ' '}, {}, /body is required/],
  ['a title of two lines', {...openRequest, TITLE: 'one\ntwo'}, {}, /one line/],
  ['a title over the limit', {...openRequest, TITLE: 'a'.repeat(257)}, {}, /over the limit/],
  ['a branch that was not pushed', {...openRequest, BRANCH: 'missing'}, {}, /"missing" is not a branch/],
  ['a missing base', {...openRequest, BASE: 'missing'}, {}, /base "missing" is not a branch/],
  ['the same branch twice', {...openRequest, BRANCH: 'main'}, {}, /must differ/],
  [
    'a branch whose pull request has another author',
    openRequest,
    {openPullRequests: [{...botDraft, user: {login: 'someone'}}]},
    /author cannot be changed/
  ],
  ['a number that is a path', {...readyRequest, PULL_REQUEST: '7/../8'}, {}, /must be a number/],
  ['a closed pull request', readyRequest, {pullRequest: {...botDraft, state: 'closed'}}, /not open/],
  [
    "someone else's pull request",
    readyRequest,
    {pullRequest: {...botDraft, user: {login: 'someone'}}},
    /only the bot's own/
  ]
]) {
  test(`${name} is refused before anything changes`, async () => {
    const {callGitHub, changes} = fakeGitHub(github);
    await assert.rejects(runRequest(request, callGitHub), reason);
    assert.deepEqual(changes, []);
  });
}

test('a branch that GitHub redirects to its new name is refused', async () => {
  const callGitHub = async () => ({name: 'renamed'});
  await assert.rejects(runRequest(openRequest, callGitHub), /not a branch/);
});

test('ready marks the bot\'s own draft', async () => {
  const graphqlAnswer = {data: {markPullRequestReadyForReview: {pullRequest: {isDraft: false}}}};
  const {callGitHub, changes} = fakeGitHub({pullRequest: botDraft, graphqlAnswer});
  assert.match(await runRequest(readyRequest, callGitHub), /Marked ready/);
  assert.deepEqual(changes.map(change => change.body.variables), [{pullRequestId: 'PR_7'}]);
});

test('ready leaves a pull request that is already ready alone', async () => {
  const {callGitHub, changes} = fakeGitHub({pullRequest: {...botDraft, draft: false}});
  assert.match(await runRequest(readyRequest, callGitHub), /Already ready/);
  assert.deepEqual(changes, []);
});

test('ready fails when GraphQL refuses inside a successful response', async () => {
  const graphqlAnswer = {data: null, errors: [{message: 'Resource not accessible by integration'}]};
  const {callGitHub} = fakeGitHub({pullRequest: botDraft, graphqlAnswer});
  await assert.rejects(runRequest(readyRequest, callGitHub), /not accessible by integration/);
});

test('a run without an explicit true for writing only checks the request', async () => {
  for (const request of [openRequest, readyRequest]) {
    const {callGitHub, changes} = fakeGitHub({pullRequest: botDraft});
    const outcome = await runRequest({...request, CHANGES_PULL_REQUESTS: undefined}, callGitHub);
    assert.match(outcome, /A real run would/);
    assert.deepEqual(changes, []);
  }
});

test('the client reports GitHub\'s reason for a refusal', async () => {
  const refusal = async () => new Response('{"message":"No commits between main and topic"}', {status: 422});
  await assert.rejects(createGitHubClient('token', refusal)('POST', '/x', {}), /HTTP 422.*No commits between/);
});

test('an error message cannot start another workflow command', () => {
  assert.equal(errorAnnotation('50%\r\n::add-mask::x'), '::error::50%25%0D%0A::add-mask::x');
});
