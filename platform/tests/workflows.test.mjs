import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';
import parseYaml from 'markdownlint-cli2/parsers/yaml';
import {FOLDERS} from '../tools/ci-plan.mjs';
import {CALLABLE_CI_WORKFLOWS, CD_WORKFLOWS} from '../tools/workflow-test-runs.mjs';
import {repoRoot} from '../agents/lib.mjs';

const execFileAsync = promisify(execFile);

const workflowDir = path.join(repoRoot, '.github/workflows');
const newWorkflowFiles = fs.readdirSync(workflowDir).filter(file => /^((ci|cd)-.*|bot-pull-request)\.yml$/.test(file));
const load = file => parseYaml(fs.readFileSync(path.join(workflowDir, file), 'utf8'));
const CD_DISPATCHER_IF = "${{ inputs.cd_test_runs != '' && (inputs.cd_test_runs != '[]' || inputs.prove_cd_test_runs == true || inputs.prove_cd_test_runs == 'true') }}";

function githubYamlFiles(directory = path.join(repoRoot, '.github')) {
  return fs.readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return githubYamlFiles(fullPath);
    return /\.ya?ml$/.test(entry.name) ? [fullPath] : [];
  });
}

// GitHub expressions support object properties, not JavaScript array or string properties. Strip quoted strings so a
// literal such as '{"include":[]}' cannot be mistaken for an unsupported property.
function expressionCode(expression) {
  return expression
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""');
}

function evaluateCdTestRunsCondition(condition, cdTestRuns, proveCdTestRuns = false) {
  const expression = String(condition)
    .trim()
    .replace(/^\$\{\{\s*/, '')
    .replace(/\s*\}\}$/, '')
    .trim();
  const match =
    /^inputs\.cd_test_runs != '' && \(inputs\.cd_test_runs != '([^']*)' \|\| inputs\.prove_cd_test_runs == true \|\| inputs\.prove_cd_test_runs == 'true'\)$/.exec(
      expression
    );
  assert.ok(match, `unsupported CD dispatcher condition: ${expression}`);
  return cdTestRuns !== '' && (cdTestRuns !== match[1] || proveCdTestRuns === true || proveCdTestRuns === 'true');
}

test('GitHub expressions in .github use no unsupported array or string properties', () => {
  const unsupported = [
    'length', 'size', 'empty', 'includes', 'startsWith', 'endsWith', 'indexOf',
    'flat', 'at', 'push', 'pop', 'shift', 'unshift', 'slice', 'splice',
    'concat', 'keys', 'values', 'entries', 'toLowerCase', 'toUpperCase', 'toString'
  ];
  for (const file of githubYamlFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
      const code = expressionCode(match[1]);
      for (const property of unsupported) {
        assert.doesNotMatch(
          code,
          new RegExp(`\\.\\s*${property}(?![A-Za-z0-9_-])`),
          `${path.relative(repoRoot, file)}: \${{ ${match[1].trim()} }} uses unsupported .${property}`
        );
      }
    }
  }
});

// A job environment is either a name or a mapping; only a mapping can suppress its deployment record.
function environmentName(environment) {
  return typeof environment === 'string' ? environment : environment?.name;
}

// True when GitHub records a deployment: any environment except a mapping with `deployment: false`.
function recordsDeployment(job) {
  return job.environment !== undefined && job.environment.deployment !== false;
}

// Jobs that stand alone, each with its reason in the workflow's comments.
const NO_TWIN = {
  'ci-pr-checks.yml': [
    'approval',
    'switch',
    'gate',
    'job-times',
    ...FOLDERS,
    ...CALLABLE_CI_WORKFLOWS.map(workflow => `test-${workflow.replace('.yml', '')}`)
  ],
  'ci-nightly.yml': ['run'],
  // The CD dispatcher has no twin: a test run must not dispatch another test run.
  'ci-workflows.yml': ['cd-test-runs'],
  'cd-map-core.yml': ['switch'],
  'cd-map-data.yml': ['switch'],
  'cd-map-contracts.yml': ['switch'],
  'cd-browser-image.yml': ['switch'],
  'cd-dev-pages.yml': ['switch', 'backend', 'deploy'],
  'ci-publish.yml': ['switch', 'select']
};

// Each twin is chosen by the mode directly, or by depending on a job that was.
function assertSelectedByMode(jobs, job) {
  const twin = `${job}-test-run`;
  const dependsOnTwin =
    [jobs[job].needs].flat().some(need => need && jobs[`${need}-test-run`]) &&
    [jobs[twin].needs].flat().every(need => need?.endsWith('-test-run'));
  if (dependsOnTwin) return;
  const conditions = [jobs[job].if, jobs[twin].if];
  const inputChoice = /inputs\.test_run != true/.test(conditions[0]) && /inputs\.test_run == true/.test(conditions[1]);
  const switchChoice = /test_run != 'true'/.test(conditions[0]) && /test_run == 'true'/.test(conditions[1]);
  assert.ok(
    inputChoice || switchChoice,
    `${job} and its twin need opposite test_run conditions: ${conditions.join(' | ')}`
  );
}

for (const file of newWorkflowFiles) {
  test(`${file}: every job has a test-run twin with the same steps`, () => {
    const {jobs} = load(file);
    const standalone = NO_TWIN[file] ?? [];
    const production = Object.keys(jobs).filter(job => !job.endsWith('-test-run') && !standalone.includes(job));
    // ci-nightly only calls ci-pr-checks; it has no production jobs of its own to twin.
    if (file === 'ci-nightly.yml') {
      assert.equal(production.length, 0, 'ci-nightly should have no production jobs');
      return;
    }
    assert.ok(production.length > 0, `${file} should have at least one production job`);
    for (const job of production) {
      const twin = jobs[`${job}-test-run`];
      assert.ok(twin, `${job} needs a ${job}-test-run twin`);
      assert.equal(environmentName(twin.environment), 'test-run', `${job}-test-run must use the test-run environment`);
      assert.notEqual(environmentName(jobs[job].environment), 'test-run', `${job} must not use the test-run environment`);
      assertSelectedByMode(jobs, job);
      if (job === 'deploy') continue;
      assert.deepEqual(twin.steps, jobs[job].steps, `${job} and its twin must share steps`);
      if (jobs[job].env)
        assert.deepEqual(
          Object.keys(twin.env),
          Object.keys(jobs[job].env),
          `${job} and its twin must define the same env`
        );
    }
  });

  test(`${file}: steps never read the test-run mode or secrets directly`, () => {
    for (const [name, job] of Object.entries(load(file).jobs)) {
      const stepsText = JSON.stringify(job.steps ?? []);
      assert.doesNotMatch(
        stepsText,
        /\$\{\{\s*(secrets|vars)\./,
        `${name} steps must read secrets and vars through env`
      );
      // The switch reads the input, and the CD dispatcher names its runs after it.
      const namesTheMode = ['switch', 'cd-test-runs'].includes(name);
      if (!namesTheMode) assert.doesNotMatch(stepsText, /test_run/, `${name} steps must not know the mode`);
    }
  });

  test(`${file}: manual runs default to test-run mode`, () => {
    const {test_run: testRun} = load(file).on.workflow_dispatch.inputs;
    assert.equal(testRun.type, 'boolean');
    assert.equal(testRun.default, true);
  });

  test(`${file}: has a make target under test-all-workflows`, () => {
    const makefile = fs.readFileSync(path.join(repoRoot, 'Makefile'), 'utf8');
    const target = `test-${file.replace('.yml', '')}`;
    assert.match(makefile.match(/^test-all-workflows:(.*)$/m)[1], new RegExp(`(^| )${target}( |$)`));
  });
}

test('CI workflows never touch production', () => {
  for (const file of newWorkflowFiles.filter(name => name.startsWith('ci-'))) {
    for (const [name, job] of Object.entries(load(file).jobs)) {
      const environment = environmentName(job.environment);
      const allowedEnvironments = ['dev', 'test-run', 'ci-approval'];
      if (environment) assert.ok(allowedEnvironments.includes(environment), `${file} ${name} uses ${environment}`);
      for (const permission of ['pages', 'id-token']) {
        assert.equal(job.permissions?.[permission], undefined, `${file} ${name} must not request ${permission}`);
      }
    }
    assert.equal(load(file).permissions.contents, 'read', `${file} must default to read-only`);
  }
});

const CD_TAGS = {
  'cd-map-core.yml': 'map-core/v',
  'cd-map-data.yml': 'map-data/v',
  'cd-map-contracts.yml': 'map-contracts/v',
  'cd-browser-image.yml': 'browser-image/v'
};

for (const [file, tagPrefix] of Object.entries(CD_TAGS))
  test(`${file}: CD checks out no application source, and only a release or a manual run can start it`, () => {
  const {jobs, permissions, on} = load(file);
  assert.deepEqual(permissions, {});
  assert.deepEqual(Object.keys(on).sort(), ['release', 'workflow_dispatch']);
  assert.deepEqual(on.release.types, ['published']);
  const checkouts = Object.values(jobs)
    .flatMap(job => job.steps ?? [])
    .filter(step => step.uses?.startsWith('actions/checkout'));
  assert.ok(checkouts.length > 0);
  for (const checkout of checkouts) {
    assert.equal(checkout.with['sparse-checkout'], '.github/actions');
    assert.equal(checkout.with['sparse-checkout-cone-mode'], false, 'cone mode would also check out root files');
  }
  assert.ok(jobs.switch.if.includes(`startsWith(github.event.release.tag_name, '${tagPrefix}')`));
  assert.equal(environmentName(jobs.publish.environment), 'package-release');
  assert.equal(environmentName(jobs['publish-test-run'].environment), 'test-run');
  assert.equal(jobs['publish-test-run'].permissions.packages, 'read', 'a test run must be unable to publish');
});

test('only cd-dev-pages deploy uses actions/deploy-pages, and no ci-* workflow does', () => {
  for (const file of newWorkflowFiles) {
    const {jobs} = load(file);
    for (const [name, job] of Object.entries(jobs)) {
      const stepsText = JSON.stringify(job.steps ?? []);
      if (file.startsWith('ci-')) {
        assert.doesNotMatch(
          stepsText,
          /actions\/deploy-pages/,
          `${file} ${name} must not use actions/deploy-pages`
        );
      }
    }
  }
  // cd-dev-pages deploy is the only job that uses deploy-pages.
  const {jobs: cdJobs} = load('cd-dev-pages.yml');
  const cdStepsText = JSON.stringify(cdJobs.deploy.steps);
  assert.match(cdStepsText, /actions\/deploy-pages/, 'cd-dev-pages deploy must use actions/deploy-pages');
  for (const [name, job] of Object.entries(cdJobs)) {
    if (name === 'deploy') continue;
    const stepsText = JSON.stringify(job.steps ?? []);
    assert.doesNotMatch(stepsText, /actions\/deploy-pages/, `cd-dev-pages ${name} must not use actions/deploy-pages`);
  }
});

// GitHub Packages requires a token even for public packages, so npm ci needs the packages permission.
test('jobs that use setup-web or install-dependencies have packages permission', () => {
  for (const file of newWorkflowFiles) {
    const {jobs, permissions: workflowPermissions} = load(file);
    for (const [name, job] of Object.entries(jobs)) {
      // Only check uses: fields, not run: text (which may mention actions in grep patterns).
      const usesPackageActions = (job.steps ?? []).some(
        step => step.uses?.includes('setup-web') || step.uses?.includes('install-dependencies')
      );
      if (!usesPackageActions) continue;
      const effectivePermissions = job.permissions ?? workflowPermissions ?? {};
      const hasPackagesRead = ['read', 'write'].includes(effectivePermissions.packages);
      assert.ok(
        hasPackagesRead,
        `${file} ${name} uses setup-web or install-dependencies but lacks packages: read`
      );
    }
  }
});

test('ci-publish pages job builds every app, because it replaces the whole site', () => {
  const stepsText = JSON.stringify(load('ci-publish.yml').jobs.pages.steps);
  assert.match(stepsText, /for app in web editor core-demo/);
  // No longer pulls :main images — builds from source instead.
  assert.doesNotMatch(stepsText, /:main/);
  // Writes version.json with commit, run_id, and built_at.
  assert.match(stepsText, /version\.json/);
  assert.match(stepsText, /GITHUB_RUN_ID/);
  // Builds from the source subdirectory (second checkout).
  assert.match(stepsText, /source\/apps/);
  const appDirectories = fs.readdirSync(path.join(repoRoot, 'apps'));
  assert.deepEqual(appDirectories.toSorted(), ['core-demo', 'editor', 'web']);
});

test('ci-publish Pages installs dependencies in its checked-out source', () => {
  const installAction = parseYaml(
    fs.readFileSync(path.join(repoRoot, '.github/actions/install-dependencies/action.yml'), 'utf8')
  );
  const installStep = installAction.runs.steps.find(step => step.run === 'npm ci --ignore-scripts');
  assert.equal(installAction.inputs.directory.default, '.');
  assert.equal(installStep['working-directory'], '${{ inputs.directory }}');

  const setupAction = parseYaml(fs.readFileSync(path.join(repoRoot, '.github/actions/setup-web/action.yml'), 'utf8'));
  assert.equal(setupAction.inputs.directory.default, '.');
  assert.equal(setupAction.runs.steps[0].with['node-version-file'], '${{ inputs.directory }}/.node-version');
  assert.equal(setupAction.runs.steps[2].with.directory, '${{ inputs.directory }}');

  const pagesSetup = load('ci-publish.yml').jobs.pages.steps.find(step => step.uses === './source/.github/actions/setup-web');
  assert.equal(pagesSetup.with.directory, 'source');
});

test('ci-publish pages job publishes dev-pages image tagged by commit', () => {
  const {jobs} = load('ci-publish.yml');
  const publishStep = jobs.pages.steps.find(s => s.uses?.includes('publish-image'));
  assert.ok(publishStep, 'pages must use publish-image action');
  assert.equal(publishStep.with.name, 'dev-pages', 'must publish dev-pages image');
  assert.equal(publishStep.with.repository, '${{ env.IMAGE_REPOSITORY }}', 'must use IMAGE_REPOSITORY');
  assert.equal(publishStep.with.commit, '${{ steps.commit.outputs.commit }}', 'must pass the validated commit SHA');
  // Dockerfile comes from the workflow checkout (first checkout), not from source/.
  // Build context is the site/ directory, because the root .dockerignore excludes it otherwise.
  assert.equal(publishStep.with.dockerfile, 'platform/pages/Dockerfile', 'must use workflow checkout Dockerfile');
  assert.equal(publishStep.with.context, 'site', 'must use site/ as build context');
});

test('cd-dev-pages find job pulls image by commit SHA', () => {
  const stepsText = JSON.stringify(load('cd-dev-pages.yml').jobs.find.steps);
  assert.match(stepsText, /docker pull/, 'must pull the image');
  assert.match(stepsText, /dev-pages/, 'must pull dev-pages image');
  assert.match(stepsText, /COMMIT_SHA/, 'must use commit SHA as tag');
  assert.match(stepsText, /docker create/, 'must create container to extract');
  assert.match(stepsText, /docker cp/, 'must copy files from container');
});

test('cd-dev-pages reads the staging backend domain and writes it before uploading Pages', () => {
  const {jobs} = load('cd-dev-pages.yml');
  const backendJob = jobs.backend;
  const validationStep = backendJob.steps.find(step => step.id === 'validate');
  assert.equal(backendJob.environment.name, 'staging');
  assert.equal(backendJob.environment.deployment, false);
  assert.deepEqual(backendJob.permissions, {});
  assert.equal(backendJob['timeout-minutes'], 5);
  assert.equal(backendJob.env.BACKEND_DOMAIN, '${{ vars.BACKEND_DOMAIN }}');
  assert.equal(backendJob.outputs.domain, '${{ steps.validate.outputs.domain }}');
  assert.ok(validationStep, 'backend job must validate the staging domain');
  assert.match(validationStep.run, /-z "\$BACKEND_DOMAIN"/, 'must reject an empty domain');
  assert.match(
    validationStep.run,
    /BACKEND_DOMAIN must be a non-empty hostname with lowercase DNS labels/,
    'must describe the accepted hostname format'
  );
  assert.match(validationStep.run, /::error::/, 'must report invalid domains');
  assert.match(validationStep.run, /domain=\$BACKEND_DOMAIN/, 'must expose the validated domain');
  assert.match(
    validationStep.run,
    /echo "Backend domain: \$BACKEND_DOMAIN" \| tee -a "\$GITHUB_STEP_SUMMARY"/,
    'must print the validated domain to stdout and the step summary'
  );

  for (const jobName of ['find', 'find-test-run']) {
    const job = jobs[jobName];
    const configurationStepIndex = job.steps.findIndex(step => step.name === 'Configure backend domain');
    const uploadStepIndex = job.steps.findIndex(step => step.uses === 'actions/upload-pages-artifact@v4');
    assert.deepEqual(job.needs, ['switch', 'backend'], `${jobName} must wait for the staging domain`);
    assert.equal(job.env.BACKEND_DOMAIN, '${{ needs.backend.outputs.domain }}');
    assert.ok(configurationStepIndex >= 0, `${jobName} must configure the backend domain`);
    assert.ok(configurationStepIndex < uploadStepIndex, `${jobName} must configure the domain before upload`);
    assert.match(job.steps[configurationStepIndex].run, /config\.backendDomain = process\.env\.BACKEND_DOMAIN/);
    const configurationRun = job.steps[configurationStepIndex].run;
    const configAssignmentIndex = configurationRun.indexOf('export WEB_CONFIG=pages-dist/web/config.json');
    assert.ok(configAssignmentIndex >= 0, `${jobName} must target Web's config in the extracted site`);
    const missingConfigGuard = configurationRun.match(
      /if \[\[ ! -f "\$WEB_CONFIG" \]\]; then([\s\S]*?)\nfi\b/
    );
    assert.ok(missingConfigGuard, `${jobName} must check that Web's config exists`);
    assert.ok(
      configAssignmentIndex < configurationRun.indexOf(missingConfigGuard[0]),
      `${jobName} must set the config path before checking it`
    );
    assert.match(
      missingConfigGuard[1],
      /echo "::error::Web config file not found: \$WEB_CONFIG"/,
      `${jobName} must report a missing Web config`
    );
    assert.match(missingConfigGuard[1], /exit 1/, `${jobName} must fail when Web's config is missing`);
    assert.ok(
      configurationRun.indexOf(missingConfigGuard[0]) < configurationRun.indexOf('node --input-type=module'),
      `${jobName} must check for the config before running Node`
    );
    assert.match(configurationRun, /const configPath = process\.env\.WEB_CONFIG;/);
    assert.match(configurationRun, /await writeFile\(configPath,/);
    assert.match(configurationRun, /config\.json: backendDomain set from BACKEND_DOMAIN/);
    assert.match(configurationRun, /tee -a "\$GITHUB_STEP_SUMMARY"/);
  }
});

test('cd-dev-pages backend domain validation accepts lowercase DNS labels only', () => {
  const {jobs} = load('cd-dev-pages.yml');
  const validationStep = jobs.backend.steps.find(step => step.id === 'validate');
  const domainPattern = validationStep.run.match(/"\$BACKEND_DOMAIN" =~ (.+) \]\]/)?.[1];
  assert.ok(domainPattern, 'backend validation must use a hostname regex');
  const domainRegex = new RegExp(domainPattern);

  for (const domain of ['a', 'api.example.com', 'api-staging-map-service.example.test']) {
    assert.match(domain, domainRegex, `${domain} should be accepted as a lowercase hostname`);
  }
  for (const domain of ['API.example.com', 'a..b', '-a.b', 'a.b-', 'https://a.b', '']) {
    assert.doesNotMatch(domain, domainRegex, `${domain} should be rejected as an invalid hostname`);
  }
});

test('cd-dev-pages backend job gates on switch and deployment triggers', () => {
  const {jobs} = load('cd-dev-pages.yml');
  const backendJob = jobs.backend;
  const backendCondition = String(backendJob.if);
  const deploymentTriggerPattern =
    /\(github\.event_name == 'workflow_dispatch' \|\| \(github\.event\.workflow_run\.event == 'push' && github\.event\.workflow_run\.head_branch == 'main' && github\.event\.workflow_run\.conclusion == 'success'\)\)/;

  assert.equal(backendJob.needs, 'switch', 'backend must wait for the test-run switch');
  assert.match(backendCondition, /!cancelled\(\)/, 'backend must not run after cancellation');
  assert.match(backendCondition, /needs\.switch\.result == 'success'/, 'backend must require a successful switch');
  assert.match(backendCondition, deploymentTriggerPattern, 'backend must own the deployment trigger condition');
  assert.doesNotMatch(backendCondition, /needs\.switch\.outputs\.test_run/, 'backend serves both find jobs');
  for (const jobName of ['find', 'find-test-run']) {
    assert.doesNotMatch(
      String(jobs[jobName].if),
      deploymentTriggerPattern,
      `${jobName} must rely on the backend trigger gate`
    );
  }
});

test('cd-dev-pages find jobs require a successful switch and backend validation', () => {
  const {jobs} = load('cd-dev-pages.yml');

  for (const jobName of ['find', 'find-test-run']) {
    const condition = String(jobs[jobName].if);
    assert.match(condition, /needs\.backend\.result == 'success'/, `${jobName} must require backend validation`);
    assert.match(condition, /needs\.switch\.result == 'success'/, `${jobName} must require a successful switch`);
    const testRunCondition = jobName === 'find' ? /test_run != 'true'/ : /test_run == 'true'/;
    assert.match(condition, testRunCondition, `${jobName} must select its test-run mode`);
  }
});

test('cd-dev-pages configuration rejects an empty backend domain before writing', () => {
  const {jobs} = load('cd-dev-pages.yml');

  for (const jobName of ['find', 'find-test-run']) {
    const configurationStep = jobs[jobName].steps.find(step => step.name === 'Configure backend domain');
    const emptyDomainGuard = configurationStep.run.match(/if \[\[ -z "\$BACKEND_DOMAIN" \]\]; then([\s\S]*?)\nfi\b/);
    assert.ok(emptyDomainGuard, `${jobName} must check for an empty backend domain`);
    assert.match(emptyDomainGuard[1], /echo "::error::.*BACKEND_DOMAIN/, `${jobName} must report an empty domain`);
    assert.match(emptyDomainGuard[1], /exit 1/, `${jobName} must fail on an empty domain`);
    assert.ok(
      configurationStep.run.indexOf(emptyDomainGuard[0]) <
        configurationStep.run.indexOf('config.backendDomain = process.env.BACKEND_DOMAIN'),
      `${jobName} must reject an empty domain before writing it`
    );
  }
});

test('jobs below the optional approval survive it being skipped', () => {
  const {jobs} = load('ci-pr-checks.yml');
  const statusFunction = /\b(always|cancelled|failure|success)\(\)/;
  for (const [name, job] of Object.entries(jobs)) {
    // A skipped ancestor skips any job whose condition has no status function, on every run but a pull request.
    if (name !== 'approval')
      assert.match(String(job.if), statusFunction, `${name} would be skipped outside pull requests`);
  }
});

// Permission levels for comparing grants against requests; write covers read.
const PERMISSION_LEVELS = {none: 0, read: 1, write: 2};

// Check that a called workflow's permissions are covered by what the caller grants.
// GitHub forbids cycles in reusable workflow calls, so no visited set is needed.
function checkCalledWorkflow(callerFile, callerJobName, callerJob, callerDefaults) {
  const calledFile = callerJob.uses.replace('./.github/workflows/', '');
  const granted = callerJob.permissions ?? callerDefaults;
  const called = load(calledFile);
  const requests = [called.permissions, ...Object.values(called.jobs).map(calledJob => calledJob.permissions)];
  for (const request of requests.filter(Boolean)) {
    for (const [permission, level] of Object.entries(request)) {
      const allows = PERMISSION_LEVELS[granted?.[permission] ?? 'none'] >= PERMISSION_LEVELS[level];
      assert.ok(
        allows,
        `${callerFile} ${callerJobName} grants ${granted?.[permission] ?? 'none'} for ${permission}, but ${calledFile} needs ${level}`
      );
    }
  }
  for (const [nestedJobName, nestedJob] of Object.entries(called.jobs)) {
    if (nestedJob.uses?.startsWith('./.github/workflows/')) {
      checkCalledWorkflow(calledFile, nestedJobName, nestedJob, called.permissions);
    }
  }
}

test('a called workflow asks for no more than its caller grants, or the whole run fails to start', () => {
  for (const file of newWorkflowFiles) {
    const {jobs, permissions: defaults} = load(file);
    for (const [name, job] of Object.entries(jobs)) {
      if (job.uses?.startsWith('./.github/workflows/')) {
        checkCalledWorkflow(file, name, job, defaults);
      }
    }
  }
});

const REUSABLE_WORKFLOW_PREFIX = './.github/workflows/';
const COMPARISON_OPERATORS = ['==', '!=', '<', '>', '<=', '>='];
// contains() and the status functions return booleans, so they can stand where a comparison does.
const BOOLEAN_FUNCTIONS = new Set([
  'always', 'cancelled', 'contains', 'endsWith', 'failure', 'startsWith', 'success'
]);

// Job outputs and string inputs are strings. Read bare inputs only when the caller declares them boolean.
function booleanInputNames(file) {
  const on = load(file).on ?? {};
  const names = [];
  for (const trigger of ['workflow_call', 'workflow_dispatch']) {
    for (const [name, input] of Object.entries(on[trigger]?.inputs ?? {})) {
      if (input?.type === 'boolean') names.push(name);
    }
  }
  return new Set(names);
}

// GitHub expressions use single-quoted strings; doubled quotes are the escape for an apostrophe.
function expressionTokens(expression, context) {
  const pattern = /\s*(==|!=|<=|>=|&&|\|\||[()!,.<>[\]]|'(?:''|[^'])*'|[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*)*|\d+)\s*/y;
  const tokens = [];
  let offset = 0;
  while (offset < expression.length) {
    pattern.lastIndex = offset;
    const match = pattern.exec(expression);
    assert.ok(match, `${context} has an unsupported expression token at ${expression.slice(offset)}`);
    tokens.push(match[1]);
    offset = pattern.lastIndex;
  }
  return tokens;
}

// Return null for unbalanced parentheses. A non-null result with no operators is one balanced value expression.
function splitTopLevelTokens(tokens, operators) {
  let depth = 0;
  const parts = [[]];
  const found = [];
  for (const token of tokens) {
    if (token === '(') depth++;
    if (token === ')') depth--;
    if (depth < 0) return null;
    if (depth === 0 && operators.includes(token)) {
      found.push(token);
      parts.push([]);
      continue;
    }
    parts.at(-1).push(token);
  }
  return depth === 0 ? {found, parts} : null;
}

function stripOuterParentheses(tokens) {
  if (tokens[0] !== '(') return null;
  let depth = 0;
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index] === '(') depth++;
    if (tokens[index] === ')') depth--;
    if (depth === 0) return index === tokens.length - 1 ? tokens.slice(1, -1) : null;
  }
  return null;
}

// A comparison can read strings on either side; the comparison itself is the boolean result.
function isValueTokens(tokens) {
  if (tokens.length === 0) return false;
  const split = splitTopLevelTokens(tokens, ['&&', '||', ...COMPARISON_OPERATORS]);
  return split !== null && split.found.length === 0;
}

function isBooleanFunctionCall(tokens) {
  if (tokens.length < 3 || !BOOLEAN_FUNCTIONS.has(tokens[0])) return false;
  return stripOuterParentheses(tokens.slice(1)) !== null;
}

function isBooleanTokens(tokens, booleanInputs) {
  const wrapped = stripOuterParentheses(tokens);
  if (wrapped) return isBooleanTokens(wrapped, booleanInputs);
  const orParts = splitTopLevelTokens(tokens, ['||']);
  if (orParts?.found.length) return orParts.parts.every(part => isBooleanTokens(part, booleanInputs));
  const andParts = splitTopLevelTokens(tokens, ['&&']);
  if (andParts?.found.length) return andParts.parts.every(part => isBooleanTokens(part, booleanInputs));
  if (tokens[0] === '!') return isBooleanTokens(tokens.slice(1), booleanInputs);
  const comparison = splitTopLevelTokens(tokens, COMPARISON_OPERATORS);
  if (comparison?.found.length === 1) return comparison.parts.every(isValueTokens);
  if (isBooleanFunctionCall(tokens)) return true;
  if (tokens.length === 1 && ['true', 'false'].includes(tokens[0])) return true;
  const path = tokens.join('');
  return path.startsWith('inputs.') && booleanInputs.has(path.slice('inputs.'.length));
}

function assertBooleanCallValue(callerFile, jobName, inputName, value, booleanInputs) {
  const context = `${callerFile} ${jobName} ${inputName}`;
  if (typeof value === 'boolean') return;
  const match = typeof value === 'string' ? /^\$\{\{([\s\S]*)\}\}$/.exec(value.trim()) : null;
  assert.ok(match, `${context} must pass a boolean literal or expression, got ${JSON.stringify(value)}`);
  const expression = match[1].trim();
  assert.ok(expression, `${context} has an empty expression`);
  assert.ok(
    isBooleanTokens(expressionTokens(expression, context), booleanInputs),
    `${context} passes a string-valued expression to a boolean input: ${expression}`
  );
}

test('reusable calls pass real booleans to boolean workflow inputs', () => {
  for (const callerFile of newWorkflowFiles) {
    const booleanInputs = booleanInputNames(callerFile);
    for (const [jobName, job] of Object.entries(load(callerFile).jobs)) {
      if (!job.uses?.startsWith(REUSABLE_WORKFLOW_PREFIX)) continue;
      const calledFile = job.uses.replace(REUSABLE_WORKFLOW_PREFIX, '');
      const calledInputs = load(calledFile).on?.workflow_call?.inputs ?? {};
      for (const [inputName, value] of Object.entries(job.with ?? {})) {
        if (calledInputs[inputName]?.type !== 'boolean') continue;
        assertBooleanCallValue(callerFile, jobName, inputName, value, booleanInputs);
      }
    }
  }
});

test('only the publish workflow writes packages, and only from main unless it is a test run', () => {
  const {jobs} = load('ci-publish.yml');
  const writers = Object.entries(jobs).filter(([, job]) => job.permissions?.packages === 'write');
  assert.deepEqual(
    writers.map(([name]) => name).toSorted(),
    ['browser-image', 'contracts-package', 'data-package', 'image', 'package', 'pages', 'pages-cleanup']
  );
  for (const [name, writer] of writers) {
    assert.match(writer.if, /github\.ref == 'refs\/heads\/main'/, `${name} could publish from a branch`);
    const twin = jobs[`${name}-test-run`];
    if (twin) {
      assert.equal(twin.permissions.packages, 'read', `a test run of ${name} must be unable to publish`);
    }
  }
  const others = newWorkflowFiles.filter(file => file.startsWith('ci-') && file !== 'ci-publish.yml');
  for (const file of others) {
    for (const [name, job] of Object.entries(load(file).jobs)) {
      // A static reusable call must grant what the called workflow's production jobs request, even though only its
      // test-run twins execute. Bound the exception to those two calls, not to any other job in either caller.
      if (file === 'ci-pr-checks.yml' && name === 'test-ci-publish') {
        assert.equal(job.uses, './.github/workflows/ci-publish.yml');
        assert.deepEqual(job.permissions, {contents: 'read', packages: 'write'});
        continue;
      }
      if (file === 'ci-nightly.yml' && name === 'run') {
        assert.equal(job.uses, './.github/workflows/ci-pr-checks.yml');
        assert.deepEqual(job.permissions, {actions: 'write', contents: 'read', packages: 'write', 'pull-requests': 'read'});
        continue;
      }
      assert.notEqual(job.permissions?.packages, 'write', `${file} ${name} must leave publishing to ci-publish`);
    }
  }
});

// The aim is 5 minutes, which the job-times job in ci-pr-checks warns about. 7 is the limit: see ADR 0006.
const JOB_TIME_LIMIT_MINUTES = 7;

// A CD test run waits for a browser-image build, so it needs longer than one job's limit. It polls rather than working.
const LONG_WAIT_JOBS = {'ci-workflows.yml': ['cd-test-runs']};

test('every job that runs has a time limit of at most 7 minutes, except the CD waiter', () => {
  for (const file of newWorkflowFiles) {
    for (const [name, job] of Object.entries(load(file).jobs)) {
      if (job.uses) continue;
      assert.ok(job['timeout-minutes'], `${file} ${name} needs timeout-minutes`);
      if (LONG_WAIT_JOBS[file]?.includes(name)) {
        assert.equal(job['timeout-minutes'], 30, `${file} ${name} must cover a browser-image test run`);
        continue;
      }
      assert.ok(job['timeout-minutes'] <= JOB_TIME_LIMIT_MINUTES, `${file} ${name} may run over the limit`);
    }
  }
});

test('job times are checked after everything else, and can only warn', () => {
  const job = load('ci-pr-checks.yml').jobs['job-times'];
  assert.equal(job.if, 'always()');
  assert.deepEqual(new Set(job.needs), new Set(['gate']));
  assert.deepEqual(job.permissions, {actions: 'read'});
  assert.doesNotMatch(job.steps[0].run, /exit 1|::error::/);
});

test('gate approval job name env matches the approval job name', () => {
  const {jobs} = load('ci-pr-checks.yml');
  const approvalJobName = jobs.approval.name;
  const gateEnv = jobs.gate.env;
  assert.equal(gateEnv.APPROVAL_JOB_NAME, approvalJobName, 'gate APPROVAL_JOB_NAME must match approval job name');
});

test('the editor workflow builds its own browser shards', () => {
  const raw = fs.readFileSync(path.join(workflowDir, 'ci-apps-editor.yml'), 'utf8');
  assert.match(raw, /node apps\/editor\/tools\/browser-matrix\.mjs/);
  assert.match(raw, /node apps\/editor\/tools\/browser-matrix\.mjs --smoke/);
  assert.match(raw, /E2E_ARGS="--shard=\$SHARD\/\$JOBS"/);
  assert.match(raw, /if \[ "\$SMOKE" = true \]; then/);
  assert.match(raw, /browser-failure-evidence-editor-shard-\$\{\{ env\.SHARD \}\}/);
});

test('each editor browser job names its exact matrix source', () => {
  const {jobs} = load('ci-apps-editor.yml');
  assert.equal(
    jobs.browser.strategy.matrix,
    '${{ fromJSON(needs.verify.outputs.browser_matrix || \'{"include":[]}\') }}'
  );
  assert.equal(
    jobs['browser-test-run'].strategy.matrix,
    '${{ fromJSON(needs.verify-test-run.outputs.browser_matrix || \'{"include":[]}\') }}'
  );
});

test('the web workflow builds its own browser shards', () => {
  const raw = fs.readFileSync(path.join(workflowDir, 'ci-apps-web.yml'), 'utf8');
  assert.match(raw, /node apps\/web\/tools\/browser-matrix\.mjs/);
  assert.match(raw, /node apps\/web\/tools\/browser-matrix\.mjs --smoke/);
  assert.match(raw, /E2E_ARGS="--shard=\$SHARD\/\$JOBS"/);
  assert.match(raw, /if \[ "\$SMOKE" = true \]; then/);
  assert.match(raw, /browser-failure-evidence-web-shard-\$\{\{ env\.SHARD \}\}/);
});

test('each web browser job names its exact matrix source', () => {
  const {jobs} = load('ci-apps-web.yml');
  assert.equal(
    jobs.browser.strategy.matrix,
    '${{ fromJSON(needs.verify.outputs.browser_matrix || \'{"include":[]}\') }}'
  );
  assert.equal(
    jobs['browser-test-run'].strategy.matrix,
    '${{ fromJSON(needs.verify-test-run.outputs.browser_matrix || \'{"include":[]}\') }}'
  );
  assert.equal(jobs.browser.name, 'Browser tests (${{ matrix.shard }}/${{ matrix.jobs }})');
  assert.equal(jobs['browser-test-run'].name, '(test-run) Browser tests (${{ matrix.shard }}/${{ matrix.jobs }})');
});

for (const file of ['cd-map-data.yml', 'cd-map-contracts.yml'])
  test(`${file} shares its publish env and steps with the test-run twin`, () => {
    const raw = fs.readFileSync(path.join(workflowDir, file), 'utf8');
    assert.match(raw, /env: &publish-env/);
    assert.match(raw, /steps: &publish-steps/);
    assert.match(raw, /env: \*publish-env/);
    assert.match(raw, /steps: \*publish-steps/);
    const {jobs} = load(file);
    assert.deepEqual(jobs['publish-test-run'].env, jobs.publish.env);
    assert.deepEqual(jobs['publish-test-run'].steps, jobs.publish.steps);
  });

test('each CD release workflow promotes only its own package', () => {
  const packagesByFile = {
    'cd-map-core.yml': '@ivanov-gv/map-core',
    'cd-map-data.yml': '@ivanov-gv/map-data',
    'cd-map-contracts.yml': '@ivanov-gv/map-contracts'
  };
  for (const [file, packageName] of Object.entries(packagesByFile)) {
    const promote = load(file).jobs.publish.steps.find(step => step.uses?.includes('promote-package'));
    assert.equal(promote.with.package, packageName, `${file} would release the wrong package`);
  }
});

// The App's key can push code and act as the bot, so only the job that main alone can start may name it.
test('only the production bot-pull-request job can reach the App key', () => {
  const botEnvironment = 'ai-contributor';
  for (const file of newWorkflowFiles) {
    for (const [name, job] of Object.entries(load(file).jobs)) {
      if (file === 'bot-pull-request.yml' && name === 'request') continue;
      assert.notEqual(environmentName(job.environment), botEnvironment, `${file} ${name} could read the App key`);
      assert.doesNotMatch(JSON.stringify(job), /AI_CONTRIBUTOR_PRIVATE_KEY/, `${file} ${name} names the App key`);
    }
  }
  const {jobs, permissions} = load('bot-pull-request.yml');
  assert.equal(environmentName(jobs.request.environment), botEnvironment);
  assert.match(jobs.request.if, /github\.event_name == 'workflow_dispatch' &&/, 'no automatic event may use the key');
  assert.deepEqual(permissions, {});
  assert.deepEqual(jobs['request-test-run'].permissions, {contents: 'read', 'pull-requests': 'read'});
});

test('bot-pull-request asks for the least the operation needs, and pins every action that could read the key', () => {
  const steps = load('bot-pull-request.yml').jobs.request.steps;
  for (const step of steps.filter(({uses}) => uses)) {
    assert.match(step.uses, /^actions\/[a-z-]+@[0-9a-f]{40}$/, 'a moved tag could steal the key');
  }
  const mint = steps.find(step => step.id === 'app-token');
  const requested = Object.entries(mint.with).filter(([input]) => input.startsWith('permission-'));
  assert.deepEqual(Object.fromEntries(requested), {
    'permission-pull-requests': 'write',
    'permission-contents': "${{ env.OPERATION == 'ready' && 'write' || 'read' }}"
  });
});

test('bot-pull-request never puts an input into shell text or checks out the requested branch', () => {
  for (const step of load('bot-pull-request.yml').jobs.request.steps) {
    assert.doesNotMatch(step.run ?? '', /\$\{\{/, 'a shell script must read its values from the environment');
    assert.equal(step.with?.ref, undefined, 'the tool must come from the revision of the workflow');
  }
});

test('CD refuses a commit that is not on main', () => {
  for (const file of Object.keys(CD_TAGS)) {
    const step = load(file).jobs.switch.steps.find(({id}) => id === 'release');
    assert.equal(step.uses, './.github/actions/resolve-release', `${file} could release any commit`);
  }
  const action = fs.readFileSync(path.join(repoRoot, '.github/actions/resolve-release/action.yml'), 'utf8');
  assert.match(action, /compare\/main\.\.\./);
});

test('cd-dev-pages triggers on workflow_run (ci-publish) with branches and workflow_dispatch with commit input', () => {
  const {on} = load('cd-dev-pages.yml');
  assert.ok(on.workflow_run, 'cd-dev-pages must trigger on workflow_run');
  assert.deepEqual(on.workflow_run.workflows, ['ci-publish']);
  assert.deepEqual(on.workflow_run.types, ['completed']);
  assert.deepEqual(on.workflow_run.branches, ['main']);
  assert.ok(on.workflow_dispatch, 'cd-dev-pages must accept workflow_dispatch');
  assert.equal(on.workflow_dispatch.inputs.commit.type, 'string');
  assert.equal(on.workflow_dispatch.inputs.test_run.default, true);
});

test('cd-dev-pages deploy is the only CD job with Pages permissions', () => {
  const {jobs} = load('cd-dev-pages.yml');
  assert.deepEqual(jobs.deploy.permissions, {pages: 'write', 'id-token': 'write'});
  // Deploy runs when find succeeds — no is_newest check; every commit deploys its own version.
  // Requires find to have succeeded so a skipped find (test-run) does not deploy.
  assert.match(jobs.deploy.if, /needs\.find\.result == 'success'/);
  assert.doesNotMatch(jobs.deploy.if, /is_newest/, 'must not check is_newest');
  assert.deepEqual(jobs.deploy.concurrency, {group: 'dev-pages', 'cancel-in-progress': false});
  // find and find-test-run must not have pages permissions
  for (const job of ['find', 'find-test-run']) {
    assert.equal(jobs[job]?.permissions?.pages, undefined, `${job} must not request pages`);
  }
});


test('cd-dev-pages has no workflow_call trigger', () => {
  assert.equal(load('cd-dev-pages.yml').on.workflow_call, undefined, 'cd-dev-pages must not use workflow_call');
});

test('cd-dev-pages find maps IMAGE_REPOSITORY from vars', () => {
  const {jobs} = load('cd-dev-pages.yml');
  // Production find maps from vars
  assert.equal(jobs.find.env.IMAGE_REPOSITORY, '${{ vars.IMAGE_REPOSITORY }}');
  // Test-run twin maps from vars
  assert.equal(jobs['find-test-run'].env.IMAGE_REPOSITORY, '${{ vars.IMAGE_REPOSITORY }}');
});

test('cd-dev-pages find uses environment dev', () => {
  const {jobs} = load('cd-dev-pages.yml');
  assert.equal(environmentName(jobs.find.environment), 'dev');
});

const validateCommitStep = './.github/actions/validate-commit';

function stepIndexWhere(steps, predicate) {
  const index = steps.findIndex(predicate);
  assert.notEqual(index, -1);
  return index;
}

test('validate-commit action accepts only a full SHA and reports what it validated', () => {
  const actionPath = path.join(repoRoot, '.github/actions/validate-commit/action.yml');
  const raw = fs.readFileSync(actionPath, 'utf8');
  const action = parseYaml(raw);
  assert.equal(action.runs.using, 'composite');
  assert.equal(action.outputs.commit.value, '${{ steps.validate.outputs.commit }}');
  assert.match(raw, /\[0-9a-f\]\{40\}/, 'must validate a 40-char hex SHA');
  assert.match(raw, /::error::/);
  assert.match(raw, /tee -a "\$GITHUB_STEP_SUMMARY"/, 'must duplicate its report to stdout for act');
  assert.equal(action.runs.steps[0].shell, 'bash');
});

test('every job that uses a requested commit validates it before using it', () => {
  const ciJobs = load('ci-publish.yml').jobs;
  for (const name of ['data-package', 'pages']) {
    const steps = ciJobs[name].steps;
    const validation = stepIndexWhere(steps, step => step.uses === validateCommitStep);
    const checkout = stepIndexWhere(
      steps,
      (step, index) =>
        index > validation &&
        step.uses?.startsWith('actions/checkout') &&
        step.with?.ref === '${{ steps.commit.outputs.commit }}'
    );
    assert.ok(checkout > validation, `${name} must check out the validated commit, not an unchecked input`);
  }
  const findSteps = load('cd-dev-pages.yml').jobs.find.steps;
  const validation = stepIndexWhere(findSteps, step => step.uses === validateCommitStep);
  const pull = stepIndexWhere(
    findSteps,
    (step, index) => index > validation && JSON.stringify(step).includes('steps.resolve.outputs.commit')
  );
  assert.ok(pull > validation, 'CD must pull only after the commit is validated');
  assert.equal(findSteps[0].with['sparse-checkout'], '.github/actions', 'CD must check out only the local action');
});

test('ci-publish pages job validates commit before it checks out source', () => {
  const steps = load('ci-publish.yml').jobs.pages.steps;
  const validation = stepIndexWhere(steps, step => step.uses === validateCommitStep);
  const source = stepIndexWhere(steps, (step, index) => index > validation && step.with?.path === 'source');
  assert.ok(source > validation);
});

test('ci-publish has a commit input for both dispatch and reusable test calls', () => {
  const {on} = load('ci-publish.yml');
  for (const trigger of ['workflow_dispatch', 'workflow_call']) {
    assert.ok(on[trigger].inputs.commit, `ci-publish must have commit input for ${trigger}`);
    assert.equal(on[trigger].inputs.commit.type, 'string');
    assert.equal(on[trigger].inputs.commit.required, false);
  }
});

test('cd-dev-pages find validates commit as 40-character SHA', () => {
  const steps = load('cd-dev-pages.yml').jobs.find.steps;
  const validation = steps.find(step => step.uses === validateCommitStep);
  assert.ok(validation, 'must validate commit through the shared action');
  assert.equal(validation.with.commit, '${{ env.COMMIT }}');
});

test('cd-dev-pages find errors when image is not found', () => {
  const stepsText = JSON.stringify(load('cd-dev-pages.yml').jobs.find.steps);
  assert.match(stepsText, /::error::.*not found/, 'must emit ::error:: when image is not found');
});

// Evaluate the backend job's if: expression against event/conclusion/branch combinations.
// On workflow_run, backend only runs when event==push, head_branch==main, and conclusion==success.
function evaluateBackendIf(expression, context, isCancelled = false) {
  let expr = expression
    .replace(/\$\{\{\s*/g, '')
    .replace(/\s*\}\}/g, '')
    .trim();
  for (const [key, value] of Object.entries(context)) {
    expr = expr.replace(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), JSON.stringify(value));
  }
  expr = expr.replace(/!cancelled\(\)/g, '(!context_cancelled)');
  return Function('context_cancelled', 'return ' + expr + ';')(isCancelled);
}

test('cd-dev-pages backend if: only deployment triggers with a successful switch run', () => {
  const backendIf = load('cd-dev-pages.yml').jobs.backend.if;

  const cases = [
    // Core case: push on main with success → runs
    {
      eventName: 'workflow_run',
      workflowRunEvent: 'push',
      workflowRunBranch: 'main',
      workflowRunConclusion: 'success',
      switchResult: 'success',
      isCancelled: false,
      expectedRun: true,
      label: 'push+main+success',
    },
    // workflow_dispatch-triggered CI run (event workflow_dispatch) → skips
    {
      eventName: 'workflow_run',
      workflowRunEvent: 'workflow_dispatch',
      workflowRunBranch: 'main',
      workflowRunConclusion: 'success',
      switchResult: 'success',
      isCancelled: false,
      expectedRun: false,
      label: 'workflow_dispatch CI run',
    },
    // Failure → skips
    {
      eventName: 'workflow_run',
      workflowRunEvent: 'push',
      workflowRunBranch: 'main',
      workflowRunConclusion: 'failure',
      switchResult: 'success',
      isCancelled: false,
      expectedRun: false,
      label: 'push+main+failure',
    },
    // Cancelled → skips
    {
      eventName: 'workflow_run',
      workflowRunEvent: 'push',
      workflowRunBranch: 'main',
      workflowRunConclusion: 'cancelled',
      switchResult: 'success',
      isCancelled: false,
      expectedRun: false,
      label: 'push+main+cancelled',
    },
    // Another branch → skips
    {
      eventName: 'workflow_run',
      workflowRunEvent: 'push',
      workflowRunBranch: 'feature-branch',
      workflowRunConclusion: 'success',
      switchResult: 'success',
      isCancelled: false,
      expectedRun: false,
      label: 'push+feature+success',
    },
    // CD workflow_dispatch runs for both production and test runs.
    {
      eventName: 'workflow_dispatch',
      workflowRunEvent: '',
      workflowRunBranch: '',
      workflowRunConclusion: '',
      switchResult: 'success',
      isCancelled: false,
      expectedRun: true,
      label: 'CD workflow_dispatch',
    },
    {
      eventName: 'workflow_dispatch',
      workflowRunEvent: '',
      workflowRunBranch: '',
      workflowRunConclusion: '',
      switchResult: 'failure',
      isCancelled: false,
      expectedRun: false,
      label: 'switch failure',
    },
    {
      eventName: 'workflow_dispatch',
      workflowRunEvent: '',
      workflowRunBranch: '',
      workflowRunConclusion: '',
      switchResult: 'success',
      isCancelled: true,
      expectedRun: false,
      label: 'cancelled backend job',
    },
  ];

  for (const testCase of cases) {
    const got = evaluateBackendIf(backendIf, {
      'github.event_name': testCase.eventName,
      'github.event.workflow_run.event': testCase.workflowRunEvent,
      'github.event.workflow_run.head_branch': testCase.workflowRunBranch,
      'github.event.workflow_run.conclusion': testCase.workflowRunConclusion,
      'needs.switch.result': testCase.switchResult,
    }, testCase.isCancelled);
    assert.equal(
      got === true,
      testCase.expectedRun,
      `${testCase.label}: want run=${testCase.expectedRun}, got ${got} (if: ${backendIf})`
    );
  }
});


// Evaluate the deploy job's if: expression against event/is_newest/find-result combinations.
// The deploy must only run on workflow_run when is_newest (so older runs don't overwrite newer sites),
// and must always run on workflow_dispatch when find succeeds (for rollback).
// It must not run when find is skipped (test-run) or fails.
function evaluateDeployIf(expressionText, context) {
  // Replace GitHub Actions expression syntax with JavaScript equivalents.
  let expression = expressionText
    .replace(/\$\{\{\s*/g, '')
    .replace(/\s*\}\}/g, '')
    .trim();
  for (const [key, value] of Object.entries(context)) {
    expression = expression.replace(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), JSON.stringify(value));
  }
  // Handle !cancelled() -> context.cancelled
  expression = expression.replace(/!cancelled\(\)/g, '(!context_cancelled)');
  return Function('context_cancelled', 'return ' + expression + ';')();
}

test('cd-dev-pages deploy gating: find-success deploys, find-fail and find-skipped skip', () => {
  const deployIf = load('cd-dev-pages.yml').jobs.deploy.if;

  const cases = [
    {event: 'workflow_run', findResult: 'success', cancelled: false, wantDeploy: true, label: 'workflow_run, find success'},
    {event: 'workflow_dispatch', findResult: 'success', cancelled: false, wantDeploy: true, label: 'dispatch, find success'},
    {event: 'workflow_dispatch', findResult: 'skipped', cancelled: false, wantDeploy: false, label: 'dispatch test run (find skipped)'},
    {event: 'workflow_dispatch', findResult: 'failure', cancelled: false, wantDeploy: false, label: 'find failed'},
  ];

  for (const testCase of cases) {
    const got = evaluateDeployIf(deployIf, {
      'github.event_name': testCase.event,
      "needs.find.result": testCase.findResult,
    });
    const deployed = got === true;
    assert.equal(
      deployed,
      testCase.wantDeploy,
      `${testCase.label}: want deploy=${testCase.wantDeploy}, got ${deployed} (if: ${deployIf})`
    );
  }
});

test('a pull request runs nothing until it is approved', () => {
  const {jobs} = load('ci-pr-checks.yml');
  assert.equal(environmentName(jobs.approval.environment), 'ci-approval');
  assert.match(jobs.approval.if, /pull_request/);
  assert.deepEqual([jobs.switch.needs].flat(), ['approval']);
  const reachesApproval = name => {
    if (name === 'approval') return true;
    return [jobs[name].needs ?? []].flat().some(reachesApproval);
  };
  for (const name of Object.keys(jobs)) assert.ok(reachesApproval(name), `${name} would run before approval`);
});

const inPlaceTestRun = workflow =>
  `\${{ needs.switch.outputs.test_run == 'true' || contains(needs.plan.outputs.ci_in_place_test_runs || needs.plan-test-run.outputs.ci_in_place_test_runs, '"${workflow}"') }}`;

// A selected folder's regular call proves the changed workflow in test-run mode, so the planner keeps that workflow out
// of the separate list and the static call below is skipped. Quoting the name inside the JSON prevents prefix matches.
test('a changed folder workflow passes test_run to its regular call, not to a second call', () => {
  const {jobs} = load('ci-pr-checks.yml');
  for (const folder of FOLDERS) {
    const workflow = `ci-${folder}.yml`;
    assert.equal(jobs[folder].with.test_run, inPlaceTestRun(workflow), `${folder} would run twice or not in test-run mode`);
    const testCall = jobs[`test-${workflow.replace('.yml', '')}`];
    assert.ok(testCall, `${workflow} needs a static call for when its folder is not selected`);
    assert.match(
      testCall.if,
      new RegExp(`contains\\(needs\\.plan\\.outputs\\.ci_test_runs, '${workflow.replaceAll('.', '\\.')}'\\)`)
    );
  }
});

test('no job in ci-pr-checks except the gate waits for a folder job', () => {
  const {jobs} = load('ci-pr-checks.yml');
  for (const [name, job] of Object.entries(jobs)) {
    if (name === 'gate') continue;
    const needs = [job.needs].flat().filter(Boolean);
    for (const folder of FOLDERS) {
      assert.ok(!needs.includes(folder), `${name} depends on ${folder}; project calls must start in parallel`);
    }
  }
});

// A changed CI workflow with no selected folder is proved by a static reusable call. The planner output decides which
// calls run; GitHub cannot build reusable calls from a matrix.
test('ci-pr-checks calls every callable CI workflow in test-run mode when it changes', () => {
  const {jobs} = load('ci-pr-checks.yml');
  for (const workflow of CALLABLE_CI_WORKFLOWS) {
    const name = `test-${workflow.replace('.yml', '')}`;
    const call = jobs[name];
    assert.ok(call, `${workflow} needs a ${name} test-run call`);
    assert.equal(call.uses, `./.github/workflows/${workflow}`, `${name} calls the wrong workflow`);
    assert.equal(call.with.test_run, true, `${name} must really run in test-run mode`);
    assert.match(call.if, /needs\.switch\.outputs\.test_run != 'true'/, `${name} must not dispatch itself`);
    // Plain string containment also evaluates to false for act's unresolved placeholder, so a dry run still parses.
    assert.match(
      call.if,
      new RegExp(`contains\\(needs\\.plan\\.outputs\\.ci_test_runs, '${workflow.replaceAll('.', '\\.')}'\\)`)
    );
    assert.ok(call.needs.includes('plan-test-run'), `${name} must also cover an everything run`);
    const called = load(workflow);
    for (const [input, value] of Object.entries(call.with)) {
      assert.ok(called.on.workflow_call?.inputs?.[input], `${workflow} has no workflow_call input ${input}`);
      if (typeof value === 'string') assert.doesNotMatch(value, /needs\.plan\.result/, `${input} must not read a job result`);
    }
  }
  for (const [name, job] of Object.entries(jobs)) {
    if (!name.startsWith('test-')) continue;
    assert.ok(CALLABLE_CI_WORKFLOWS.includes(`${job.uses.replace('./.github/workflows/', '')}`), `${name} is an unknown test call`);
  }
});

// A static test call proves a changed workflow's jobs and steps with one shard from that workflow's own project.
const staticTestCallInputs = {
  'test-bot-pull-request': {
    test_run: true,
    operation: 'ready',
    pull_request: '972',
    branch: 'main',
    base: '${{ github.head_ref || github.ref_name }}',
    title: 'Test run of bot-pull-request',
    body: 'Never opened.'
  },
  'test-ci-apps-core-demo': {test_run: true},
  'test-ci-apps-editor': {test_run: true, smoke: true},
  'test-ci-apps-web': {test_run: true, smoke: true},
  'test-ci-backend': {test_run: true},
  'test-ci-browser-image': {test_run: true},
  'test-ci-contracts': {test_run: true},
  'test-ci-data': {test_run: true},
  'test-ci-docs': {test_run: true},
  'test-ci-map-core': {test_run: true},
  'test-ci-platform': {test_run: true},
  'test-ci-publish': {test_run: true, commit: '${{ github.event.pull_request.head.sha || github.sha }}'},
  'test-ci-tests': {test_run: true},
  'test-ci-workflows': {test_run: true}
};

test('every static test call passes inputs meant for its workflow', () => {
  const {jobs} = load('ci-pr-checks.yml');
  const callNames = Object.keys(jobs).filter(name => name.startsWith('test-'));
  assert.deepEqual(
    Object.keys(staticTestCallInputs).toSorted(),
    callNames.toSorted(),
    'the input map must cover every static test call'
  );
  for (const [name, expected] of Object.entries(staticTestCallInputs)) {
    assert.deepEqual(jobs[name].with, expected, `${name} passes the wrong inputs`);
  }
  assert.equal('smoke' in jobs['apps-editor'].with, false, 'the regular editor call uses the app-owned shard count');
});

test('the browser test calls use their app-owned shards with tagged phone tests', () => {
  const {jobs} = load('ci-pr-checks.yml');
  assert.deepEqual(jobs['test-ci-apps-web'].with, {test_run: true, smoke: true}, 'the web test call proves one shard');
  assert.deepEqual(
    jobs['test-ci-apps-editor'].with,
    {test_run: true, smoke: true},
    'the editor test call proves one shard'
  );
});

// CD workflows cannot be reusable, so ci-workflows dispatches them and waits for the real conclusion.
test('ci-pr-checks dispatches CD test runs on a regular PR run even when workflows runs in place', () => {
  const {jobs} = load('ci-pr-checks.yml');
  const call = jobs.workflows;
  assert.equal(call.uses, './.github/workflows/ci-workflows.yml');
  assert.match(call.if, /!cancelled\(\)/);
  assert.equal(call.permissions.actions, 'write', 'the CD dispatcher needs to dispatch workflows');
  assert.equal(call.permissions.packages, 'read', 'the artifact checks need to read packages');
  assert.equal(call.with.test_run, inPlaceTestRun('ci-workflows.yml'), 'a changed workflows call runs in place');
  assert.equal(
    call.with.cd_test_runs,
    "${{ needs.switch.outputs.test_run == 'true' && '[]' || (needs.plan.outputs.cd_test_runs || needs.plan-test-run.outputs.cd_test_runs || '[]') }}",
    'only a test run of ci-pr-checks suppresses dispatch, not an in-place test run of ci-workflows'
  );
  assert.equal(
    call.with.prove_cd_test_runs,
    "${{ (needs.plan.outputs.prove_cd_test_runs || needs.plan-test-run.outputs.prove_cd_test_runs) == 'true' }}",
    'the planner must tell an in-place call to prove an empty dispatcher'
  );
  assert.equal(call.with.head_sha, '${{ github.event.pull_request.head.sha || github.sha }}');
  assert.equal(jobs['test-ci-workflows'].with.cd_test_runs, undefined, 'the static test call must not dispatch CD workflows');
  assert.equal(jobs['test-ci-workflows'].with.prove_cd_test_runs, undefined, 'the static test call must not prove the dispatcher');
  const dispatcher = load('ci-workflows.yml').jobs['cd-test-runs'];
  assert.equal(dispatcher.if, CD_DISPATCHER_IF);
  assert.doesNotMatch(dispatcher.if, /inputs\.test_run/, 'the dispatcher is gated on the list or an in-place proof');
});

test('ci-workflows dispatches and waits for a real CD test run, never a dry run', () => {
  const {on, jobs} = load('ci-workflows.yml');
  assert.deepEqual(Object.keys(on).sort(), ['pull_request', 'workflow_call', 'workflow_dispatch']);
  assert.ok(on.workflow_call.inputs.cd_test_runs, 'callers must be able to pass the changed CD workflows');
  assert.equal(on.workflow_call.inputs.cd_test_runs.type, 'string');
  assert.equal(on.workflow_call.inputs.prove_cd_test_runs.type, 'boolean', 'an in-place call can prove an empty list');
  assert.ok(on.workflow_call.inputs.head_sha, 'callers must pass the head commit');
  const dispatcher = jobs['cd-test-runs'];
  assert.ok(dispatcher, 'the old evidence job must be replaced by a dispatcher');
  assert.equal(dispatcher.if, CD_DISPATCHER_IF);
  assert.doesNotMatch(dispatcher.if, /github\.event_name/, 'the caller is a PR, not a workflow_call event');
  assert.equal(dispatcher.permissions.actions, 'write');
  assert.equal(dispatcher.permissions.packages, 'read');
  assert.equal(dispatcher.permissions['contents'], 'read');
  assert.equal(dispatcher.environment, undefined, 'the dispatcher itself is not a test-run twin');
  const stepsText = JSON.stringify(dispatcher.steps);
  assert.match(stepsText, /workflow-test-runs\.mjs/, 'must run the real orchestrator');
  assert.match(stepsText, /sparse-checkout/, 'must check out only the orchestrator and its dependencies');
  assert.match(stepsText, /RUN_ID/, 'must pass a unique run id for the test version');
  assert.match(stepsText, /HEAD_SHA/, 'must pass the head commit to reuse an earlier test run');
  assert.match(stepsText, /BRANCH/, 'must dispatch on the pull request branch');
  assert.doesNotMatch(stepsText, /--dry-run|-n\b/, 'only act parses; the workflow must run the dispatch');
});

test('the CD dispatcher needs no main history fetch', () => {
  const stepsText = JSON.stringify(load('ci-workflows.yml').jobs['cd-test-runs'].steps);
  assert.doesNotMatch(stepsText, /\bgit (fetch|log)\b/, 'registry tags replace the main history scan');
  assert.doesNotMatch(stepsText, /refs\/remotes\/origin\/main|--depth=20/);
});

test('the CD dispatcher runs for selected workflows or an in-place proof, never for an empty list alone', () => {
  const {jobs} = load('ci-workflows.yml');
  const condition = jobs['cd-test-runs'].if;
  assert.equal(evaluateCdTestRunsCondition(condition, ''), false, 'an unset input must not dispatch');
  assert.equal(evaluateCdTestRunsCondition(condition, '', true), false, 'an unset input cannot be proved');
  assert.equal(evaluateCdTestRunsCondition(condition, '[]'), false, 'the planner emits [] for an empty selection');
  assert.equal(evaluateCdTestRunsCondition(condition, '[]', true), true, 'an in-place change proves the empty-list job');
  assert.equal(evaluateCdTestRunsCondition(condition, '["cd-dev-pages.yml"]'), true, 'a selected CD workflow must dispatch');
});

test('every CD workflow can accept the inputs the dispatcher sends', () => {
  for (const workflow of CD_WORKFLOWS) {
    const {on} = load(workflow);
    const inputs = on.workflow_dispatch.inputs;
    for (const input of ['test_run', 'commit']) assert.ok(inputs[input], `${workflow} has no ${input} dispatch input`);
    assert.equal(inputs.test_run.type, 'boolean');
    assert.match(String(load(workflow)['run-name']), /test_run=/, `${workflow} must title its test runs`);
    if (workflow === 'cd-dev-pages.yml') {
      assert.ok(inputs.test_id, 'cd-dev-pages needs a unique test id because it has no version input');
    } else {
      assert.ok(inputs.version, `${workflow} needs a version input for a collision-free test run`);
    }
  }
  const {on} = load('cd-dev-pages.yml');
  assert.match(String(load('cd-dev-pages.yml')['run-name']), /inputs\.test_id/, 'the test id must reach the run name');
  assert.equal(on.workflow_dispatch.inputs.test_id.type, 'string');
});

test('dispatchable workflows title their test runs with test_run=true', () => {
  for (const workflow of [...CD_WORKFLOWS, 'bot-pull-request.yml', 'ci-publish.yml', 'ci-pr-checks.yml']) {
    const runName = String(load(workflow)['run-name']);
    assert.match(runName, /workflow_dispatch/, `${workflow} run-name must branch on workflow_dispatch`);
    assert.match(runName, /test_run=/, `${workflow} run-name must format test_run=`);
    assert.match(runName, /inputs\.test_run/, `${workflow} run-name must include the requested mode`);
    assert.doesNotMatch(runName, /workflow_call/, `${workflow} must not depend on the caller's event name`);
  }
});

test('ci-publish is callable in test-run mode with the caller commit', () => {
  const {on} = load('ci-publish.yml');
  assert.equal(on.workflow_call.inputs.test_run.type, 'boolean');
  assert.equal(on.workflow_call.inputs.test_run.required, true);
  assert.equal(on.workflow_call.inputs.commit.type, 'string');
  assert.equal(on.workflow_call.inputs.run_all.type, 'boolean');
  assert.equal(on.workflow_call.inputs.run_all.default, false, 'a PR test call plans what the PR changes');
  const plan = load('ci-publish.yml').jobs.plan;
  assert.match(plan.env.RUN_ALL, /inputs\.run_all/, 'run_all is controlled by the caller');
  assert.doesNotMatch(plan.env.RUN_ALL, /inputs\.test_run/, 'test_run must not force every publish job');
});

test('reusable calls work under the caller pull_request event', () => {
  const {jobs} = load('ci-workflows.yml');
  assert.ok(!/github\.event_name/.test(String(jobs['cd-test-runs'].if)), 'CD dispatch must not need workflow_call');
  const plan = load('ci-publish.yml').jobs.plan;
  assert.ok(!/github\.event_name == 'workflow_call'/.test(String(plan.env.RUN_ALL)), 'publish test must read its input');
});

test('ci-publish has a pages job that writes packages only from main', () => {
  const {jobs} = load('ci-publish.yml');
  assert.ok(jobs.pages, 'ci-publish must contain a pages job');
  assert.equal(jobs.pages.permissions.packages, 'write', 'pages must write packages');
  assert.match(jobs.pages.if, /github\.ref == 'refs\/heads\/main'/, 'pages could publish from a branch');
  assert.equal(jobs['pages-test-run'].permissions.packages, 'read', 'a test run of pages must be unable to publish');
});

test('ci-pr-checks has no push trigger, so only PRs and the nightly run check', () => {
  const {on} = load('ci-pr-checks.yml');
  assert.equal(on.push, undefined, 'ci-pr-checks must not trigger on push');
  assert.equal(on.schedule, undefined, 'ci-pr-checks must not have a schedule trigger');
});

test('ci-nightly calls ci-pr-checks with run_all and phone_tests set to all', () => {
  const {jobs} = load('ci-nightly.yml');
  const runJob = jobs.run;
  assert.equal(runJob.uses, './.github/workflows/ci-pr-checks.yml', 'ci-nightly must call ci-pr-checks');
  assert.equal(runJob.with.run_all, true, 'ci-nightly must pass run_all: true');
  assert.equal(runJob.with.phone_tests, 'all', 'ci-nightly must pass phone_tests: all');
  assert.equal(runJob.permissions.actions, 'write', 'the reusable calls need actions: write statically');
  assert.equal(runJob.permissions.packages, 'write', 'the reusable calls need packages: write statically');
});

test('ci-publish triggers on push to main, workflow dispatch, and reusable test calls', () => {
  const {on} = load('ci-publish.yml');
  assert.deepEqual(Object.keys(on).sort(), ['push', 'workflow_call', 'workflow_dispatch'], 'ci-publish trigger set');
  assert.deepEqual(on.push.branches, ['main'], 'ci-publish must only trigger on main');
});

test('ci-publish publishes a map-data dev package when the plan selects data', () => {
  const {jobs} = load('ci-publish.yml');
  assert.equal(jobs.plan.outputs.data, '${{ steps.plan.outputs.data }}');
  assert.equal(jobs['plan-test-run'].outputs.data, '${{ steps.plan.outputs.data }}');
  const publish = jobs['data-package'];
  assert.match(publish.if, /needs\.plan\.outputs\.data == 'true' \|\| needs\.plan-test-run\.outputs\.data == 'true'/);
  assert.match(publish.if, /github\.ref == 'refs\/heads\/main'/, 'the data package could be published from a branch');
  const packageStep = publish.steps.find(step => step.uses?.includes('publish-dev-package'));
  assert.ok(packageStep, 'the data package job must use publish-dev-package');
  assert.equal(packageStep.with.directory, '${{ env.PACKAGE_DIRECTORY }}', 'the step must use the job\'s package root');
  assert.equal(publish.env.PACKAGE_DIRECTORY, 'source/data', 'the requested source must be published');
  assert.equal(publish.env.PACKAGE_COMMIT, '${{ inputs.commit || github.sha }}', 'dispatch must select a commit');
  const checkouts = publish.steps.filter(step => step.uses === 'actions/checkout@v7');
  assert.equal(checkouts.length, 2, 'the action revision and source commit need separate checkouts');
  assert.equal(checkouts[0].with.ref, undefined, 'local actions must come from the workflow revision');
  assert.equal(checkouts[1].with.ref, '${{ steps.commit.outputs.commit }}', 'the data job must check out that commit');
  assert.equal(checkouts[1].with.path, 'source');
  assert.equal(
    packageStep.with.commit,
    '${{ steps.commit.outputs.commit }}',
    'the package identity must use that commit'
  );
  assert.deepEqual(jobs['data-package-test-run'].steps, publish.steps);
  assert.deepEqual(jobs['data-package-test-run'].env, publish.env);
  assert.equal(environmentName(jobs['data-package-test-run'].environment), 'test-run');
});

test('ci-publish publishes a map-contracts dev package when the plan selects contracts', () => {
  const raw = fs.readFileSync(path.join(workflowDir, 'ci-publish.yml'), 'utf8');
  assert.match(raw, /env: &data-package-env/);
  assert.equal((raw.match(/steps: &publish-package-steps/g) || []).length, 1, 'the publishing steps need one anchor');
  assert.equal(
    (raw.match(/steps: \*publish-package-steps/g) || []).length,
    3,
    'every other package job must share the steps'
  );
  assert.doesNotMatch(raw, /&data-package-steps|&contracts-package-steps|\*data-package-steps|\*contracts-package-steps/);
  const {jobs} = load('ci-publish.yml');
  assert.equal(jobs.plan.outputs.contracts, '${{ steps.plan.outputs.contracts }}');
  assert.equal(jobs['plan-test-run'].outputs.contracts, '${{ steps.plan.outputs.contracts }}');
  const publish = jobs['contracts-package'];
  assert.match(publish.if, /needs\.plan\.outputs\.contracts == 'true' \|\| needs\.plan-test-run\.outputs\.contracts == 'true'/);
  assert.match(publish.if, /github\.ref == 'refs\/heads\/main'/, 'the contracts package could be published from a branch');
  const packageStep = publish.steps.find(step => step.uses?.includes('publish-dev-package'));
  assert.ok(packageStep, 'the contracts package job must use publish-dev-package');
  assert.equal(packageStep.with.directory, '${{ env.PACKAGE_DIRECTORY }}', 'the step must use the job\'s package root');
  assert.equal(publish.env.PACKAGE_DIRECTORY, 'source/packages/contracts', 'the requested source must be published');
  assert.equal(publish.env.PACKAGE_COMMIT, '${{ inputs.commit || github.sha }}', 'dispatch must select a commit');
  const checkouts = publish.steps.filter(step => step.uses === 'actions/checkout@v7');
  assert.equal(checkouts.length, 2, 'the action revision and source commit need separate checkouts');
  assert.equal(checkouts[0].with.ref, undefined, 'local actions must come from the workflow revision');
  assert.equal(checkouts[1].with.ref, '${{ steps.commit.outputs.commit }}', 'the contracts job must check out that commit');
  assert.equal(checkouts[1].with.path, 'source');
  assert.equal(
    packageStep.with.commit,
    '${{ steps.commit.outputs.commit }}',
    'the package identity must use that commit'
  );
  assert.deepEqual(publish.steps, jobs['data-package'].steps, 'both packages must share the publishing steps');
  assert.deepEqual(jobs['contracts-package-test-run'].steps, publish.steps);
  assert.deepEqual(jobs['contracts-package-test-run'].env, publish.env);
  assert.equal(environmentName(jobs['contracts-package-test-run'].environment), 'test-run');
});

const publishActionPath = path.join(repoRoot, '.github/actions/publish-dev-package/action.yml');

test('publish-dev-package versions a requested commit, not the workflow ref', () => {
  const action = fs.readFileSync(publishActionPath, 'utf8');
  assert.match(action, /^\s{2}commit:$/m, 'the action must accept a source commit');
  assert.match(action, /COMMIT_SHA: \$\{\{ inputs\.commit \|\| github\.sha \}\}/);
});

test('publish-dev-package checks registry auth before every publish', () => {
  const action = parseYaml(fs.readFileSync(publishActionPath, 'utf8'));
  assert.equal(action.runs.using, 'composite');
  const publishSteps = action.runs.steps.filter(step => (step.run ?? '').includes('npm publish'));
  assert.equal(publishSteps.length, 1, 'the action needs one publish step');
  const {run, env} = publishSteps[0];
  assert.equal(env.NODE_AUTH_TOKEN, '${{ inputs.token }}', 'the registry check must use the action token');
  const authIndex = run.indexOf('npm whoami --registry https://npm.pkg.github.com');
  const publishCommand = run.match(/^\s*npm publish\b/m);
  assert.notEqual(authIndex, -1, 'the action must check registry auth before publishing');
  assert.ok(publishCommand && publishCommand.index > authIndex, 'the auth check must run before npm publish');
  assert.match(run, /NPM_CONFIG_USERCONFIG/, 'a folder outside the workspace needs a userconfig');
  assert.match(run, /\$\{NODE_AUTH_TOKEN\}/, 'npm must read the token from the environment, not a file');
  assert.match(run, /_authToken/, 'the userconfig must map the registry token');
  assert.match(run, /mktemp/, 'the userconfig must live outside the repository');
  assert.doesNotMatch(run, /test_run/, 'both modes must run the same auth check');
});

test('every dev-package publish job shares the auth-checking action', () => {
  const {jobs} = load('ci-publish.yml');
  for (const name of [
    'package',
    'package-test-run',
    'data-package',
    'data-package-test-run',
    'contracts-package',
    'contracts-package-test-run'
  ]) {
    assert.ok(
      jobs[name].steps.some(step => step.uses === './.github/actions/publish-dev-package'),
      `${name} must use the action that checks registry auth`
    );
  }
});

// The nightly schedule is paused (issue #319): only a dispatch runs it, and the commented cron stays ready to restore.
test('ci-nightly runs on dispatch while its nightly schedule is paused', () => {
  const {on} = load('ci-nightly.yml');
  assert.deepEqual(Object.keys(on).sort(), ['workflow_dispatch'], 'ci-nightly trigger set');
  const text = fs.readFileSync(path.join(workflowDir, 'ci-nightly.yml'), 'utf8');
  assert.match(text, /^\s*#\s*schedule:\s*$/m, 'the paused schedule must stay in the file, commented out');
  assert.match(text, /^\s*#\s*- cron: '[^']+'\s*$/m, 'the paused cron must stay in the file, commented out');
});

test('runs on main never share a concurrency group', () => {
  assert.match(
    load('ci-pr-checks.yml').concurrency.group,
    /github\.event_name == 'pull_request' && github\.ref \|\| github\.run_id/
  );
});

test('ci-pr-checks calls every folder workflow, and the gate needs all of them', () => {
  const {jobs} = load('ci-pr-checks.yml');
  for (const folder of FOLDERS) {
    assert.equal(jobs[folder]?.uses, `./.github/workflows/ci-${folder}.yml`, `${folder} needs a pipeline`);
    assert.ok(fs.existsSync(path.join(workflowDir, `ci-${folder}.yml`)));
    assert.match(
      jobs[folder].if,
      new RegExp(
        `needs\\.plan\\.outputs\\.${folder} == 'true' \\|\\| needs\\.plan-test-run\\.outputs\\.${folder} == 'true'`
      )
    );
    assert.match(jobs[folder].if, /!cancelled\(\)/);
  }
  const {gate} = jobs;
  assert.equal(gate.name, 'CI gate', 'the ruleset requires this exact name');
  assert.equal(gate.if, 'always()');
  const jobsAfterGate = ['gate', 'job-times'];
  assert.deepEqual(new Set(gate.needs), new Set(Object.keys(jobs).filter(job => !jobsAfterGate.includes(job))));
  // Gate needs actions:read to fetch jobs for the run budget check.
  assert.deepEqual(gate.permissions, {actions: 'read'}, 'gate permissions must be exactly actions:read');
});

test('CI gate checks run budget with aim and limit env vars', () => {
  const {gate} = load('ci-pr-checks.yml').jobs;
  const stepsText = JSON.stringify(gate.steps);
  assert.match(stepsText, /Check run budget/, 'gate must have a run budget step');
  assert.equal(gate.env.RUN_AIM_SECONDS, 300, 'gate must define RUN_AIM_SECONDS');
  assert.equal(gate.env.RUN_LIMIT_SECONDS, 420, 'gate must define RUN_LIMIT_SECONDS');
  assert.match(String(gate.env.CD_TEST_RUNS), /cd_test_runs/, 'gate must know when it waits for CD test runs');
  assert.match(stepsText, /run-budget\.mjs/, 'run budget step must use run-budget.mjs');
  assert.match(
    stepsText,
    /jobs\?per_page=100\\?" --paginate --slurp/,
    'the budget must read every page as one document'
  );
  assert.match(stepsText, /\$CD_TEST_RUNS/, 'the budget must receive the CD test runs');
});

test('CI gate requires explicit proofs_determined=true from the active PR plan job only on pull_request', async () => {
  const workflow = load('ci-pr-checks.yml');
  const step = workflow.jobs.gate.steps.find(s => s.name === 'Require every planned job to pass');
  const script = step.run;
  assert.match(script, /EVENT_NAME.*pull_request/, 'proof guard must be PR-only');
  assert.match(script, /proofs_determined=missing/, 'missing output must be treated as missing');

  const run = async env => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'gate-proofs-'));
    const summary = path.join(dir, 'summary.md');
    await fs.promises.writeFile(summary, '');
    try {
      await execFileAsync('bash', ['-ec', script], {
        cwd: dir,
        env: {
          ...process.env,
          RESULTS: JSON.stringify({plan: {result: env.PLAN_RESULT || 'skipped'}, 'plan-test-run': {result: env.PLAN_TEST_RUN_RESULT || 'skipped'}}),
          PLAN_RESULT: env.PLAN_RESULT || 'skipped',
          PLAN_TEST_RUN_RESULT: env.PLAN_TEST_RUN_RESULT || 'skipped',
          PLAN_PROOFS_DETERMINED: env.PLAN_PROOFS_DETERMINED ?? '',
          PLAN_TEST_RUN_PROOFS_DETERMINED: env.PLAN_TEST_RUN_PROOFS_DETERMINED ?? '',
          EVENT_NAME: env.EVENT_NAME,
          GITHUB_STEP_SUMMARY: summary
        }
      });
      return {code: 0};
    } catch (error) {
      return {code: error.code ?? 1, stderr: String(error.stderr || '')};
    } finally {
      await fs.promises.rm(dir, {recursive: true, force: true});
    }
  };

  for (const proofs of ['false', '', 'missing']) {
    const result = await run({
      EVENT_NAME: 'pull_request',
      PLAN_RESULT: 'success',
      PLAN_PROOFS_DETERMINED: proofs
    });
    assert.notEqual(result.code, 0, `PR gate must fail when proofs_determined is ${proofs || 'missing'}`);
  }

  const ok = await run({EVENT_NAME: 'pull_request', PLAN_RESULT: 'success', PLAN_PROOFS_DETERMINED: 'true'});
  assert.equal(ok.code, 0, 'PR gate must pass when active plan reports proofs_determined=true');

  for (const EVENT_NAME of ['workflow_dispatch', 'push']) {
    for (const proofs of ['false', '', 'missing']) {
      const result = await run({
        EVENT_NAME,
        PLAN_RESULT: 'success',
        PLAN_PROOFS_DETERMINED: proofs
      });
      assert.equal(result.code, 0, `${EVENT_NAME} must keep previous behaviour when proofs_determined is ${proofs || 'missing'}`);
    }
  }
});

// Behavior tests for the real "Check run budget" step.
// Extract the gate's run script, run it with `bash -e` (as GitHub does), with a fake `gh`
// that returns one JSON object per page, or an array of pages when the step passes --slurp.
const {gate: gateJob} = load('ci-pr-checks.yml').jobs;
const runBudgetStep = gateJob.steps.find(step => step.name === 'Check run budget');
const runBudgetScript = runBudgetStep.run;

// Build one API response page with the approval job completed at a given offset (seconds ago).
function makeJobsPage(secondsAgo) {
  const completedAt = new Date(Date.now() - secondsAgo * 1000).toISOString();
  return {jobs: [{name: 'Approve CI run', completed_at: completedAt, started_at: completedAt}]};
}

function shellQuoted(text) {
  return String(text).replace(/'/g, "'\\''");
}

// Run the "Check run budget" step script in a temp dir with a fake `gh` and the real run-budget.mjs.
// jobsInput is one or more API response pages; a non-JSON string stays raw for the bad-input test.
// Returns {code, stdout, stderr}.
async function runBudgetBehaviorTest(jobsInput, shouldFailGh, attemptJson, cdTestRuns = '[]') {
  const temporaryDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'run-budget-behavior-'));
  const isApiInput = typeof jobsInput !== 'string' || /^\s*[{[]/.test(jobsInput);
  const responsePages = isApiInput ? [jobsInput].flat() : [];
  const slurpedJson = isApiInput ? JSON.stringify(responsePages) : jobsInput;
  const rawPages = isApiInput ? responsePages.map(page => JSON.stringify(page)).join('\n') : jobsInput;

  // Create the fake gh script that distinguishes the attempt endpoint from the jobs endpoint and honours --slurp.
  const slurpedEscaped = shellQuoted(slurpedJson);
  const rawEscaped = shellQuoted(rawPages);
  const attemptEscaped = shellQuoted(attemptJson ?? '{}');
  const ghScript = `#!/usr/bin/env bash
if [ "${shouldFailGh}" = "true" ]; then
  echo "API error" >&2
  exit 1
fi
case "$@" in
  *'/attempts/'*/jobs*)
    if [[ " $* " == *' --slurp '* ]]; then
      echo '${slurpedEscaped}'
    else
      echo '${rawEscaped}'
    fi
    ;;
  *'/attempts/'*)
    echo '${attemptEscaped}'
    ;;
  *)
    echo '${slurpedEscaped}'
    ;;
esac
`;
  const ghPath = path.join(temporaryDirectory, 'gh');
  await fs.promises.writeFile(ghPath, ghScript);
  await fs.promises.chmod(ghPath, 0o755);

  // Copy the run-budget.mjs script into the temp dir under platform/tools
  const toolsDirectory = path.join(temporaryDirectory, 'platform', 'tools');
  await fs.promises.mkdir(toolsDirectory, {recursive: true});
  const runBudgetSource = path.join(repoRoot, 'platform', 'tools', 'run-budget.mjs');
  await fs.promises.copyFile(runBudgetSource, path.join(toolsDirectory, 'run-budget.mjs'));

  const env = {
    PATH: temporaryDirectory + ':' + process.env.PATH,
    GH_TOKEN: 'fake-token',
    GH_REPO: 'owner/repo',
    RUN_ID: '123',
    RUN_ATTEMPT: '1',
    EVENT_NAME: 'pull_request',
    RUN_AIM_SECONDS: '300',
    RUN_LIMIT_SECONDS: '420',
    APPROVAL_JOB_NAME: 'Approve CI run',
    CD_TEST_RUNS: cdTestRuns,
    GITHUB_STEP_SUMMARY: path.join(temporaryDirectory, 'summary'),
  };

  try {
    const result = await execFileAsync('bash', ['-e', '-c', runBudgetScript], {env, cwd: temporaryDirectory});
    return {code: 0, stdout: result.stdout, stderr: result.stderr};
  } catch (err) {
    return {code: err.code, stdout: err.stdout || '', stderr: err.stderr || ''};
  } finally {
    await fs.promises.rm(temporaryDirectory, {recursive: true, force: true});
  }
}

test('run budget: over the limit exits 1 with ::error::', async () => {
  // 500s ago — over the 420s limit.
  const result = await runBudgetBehaviorTest(makeJobsPage(500), false);
  assert.equal(result.code, 1, 'over the limit must exit 1');
  assert.match(result.stdout, /::error::/, 'over the limit must emit ::error::');
});

test('run budget: waiting for CD test runs exempts the whole PR run', async () => {
  const result = await runBudgetBehaviorTest(makeJobsPage(500), false, undefined, '["cd-browser-image.yml"]');
  assert.equal(result.code, 0, 'the CD waiter has its own timeout, so the gate must not fail');
  assert.match(result.stdout, /waiting for CD test runs: cd-browser-image\.yml/, 'the exemption must be visible');
  assert.doesNotMatch(result.stdout, /::error::/, 'an exempt run must not emit ::error::');
});

test('run budget: between aim and limit exits 0 with ::warning::', async () => {
  // 360s ago — between 300s aim and 420s limit.
  const result = await runBudgetBehaviorTest(makeJobsPage(360), false);
  assert.equal(result.code, 0, 'between aim and limit must exit 0');
  assert.match(result.stdout, /::warning::/, 'between aim and limit must emit ::warning::');
});

test('run budget: under the aim exits 0 with no warning', async () => {
  // 200s ago — under the 300s aim.
  const result = await runBudgetBehaviorTest(makeJobsPage(200), false);
  assert.equal(result.code, 0, 'under the aim must exit 0');
  assert.doesNotMatch(result.stdout, /::warning::/, 'under the aim must not warn');
  assert.doesNotMatch(result.stdout, /::error::/, 'under the aim must not error');
});

test('run budget: two pages of jobs are read as one document', async () => {
  // Without --slurp the fake gh emits one JSON object per page, as GitHub's CLI does.
  const secondPage = {jobs: [{name: 'Check job times', started_at: new Date().toISOString()}]};
  const result = await runBudgetBehaviorTest([makeJobsPage(360), secondPage], false);
  assert.equal(result.code, 0, 'two pages must not crash the budget step');
  assert.match(result.stdout, /360s elapsed/, 'two pages must produce a numeric budget line');
  assert.doesNotMatch(result.stdout, /unreadable/, 'two pages must not fall back to an unreadable budget');
  assert.match(result.stdout, /::warning::/, '360s is over the aim');
});

test('run budget: gh fails exits 0 with ::warning::', async () => {
  const result = await runBudgetBehaviorTest('', true);
  assert.equal(result.code, 0, 'gh failure must exit 0');
  assert.match(result.stdout, /::warning::/, 'gh failure must emit ::warning::');
});

test('run budget: script crashes exits 0 with ::warning::', async () => {
  // Point the script at a missing file by using a bad script path.
  // We simulate this by having the fake gh succeed but providing invalid JSON.
  const result = await runBudgetBehaviorTest('not-valid-json', false);
  assert.equal(result.code, 0, 'script crash must exit 0');
  // The script outputs "unreadable" verdict, which the step treats as a warning.
  assert.match(result.stdout, /::warning::/, 'script crash must emit ::warning::');
});

// Real data: run 43710253591, attempt 2
// Approval completed at 11:43:04Z, attempt started at 12:15:04Z, gate at 12:15:17Z.
// Without run_started_at: 1933s from approval → fail. With run_started_at: 13s → ok.
test('run budget: rerun with run_started_at uses attempt start, not approval (run 43710253591)', async () => {
  // Simulate a rerun: approval was long ago, but the attempt just started.
  // The attempt endpoint returns a recent run_started_at.
  const runStartedAt = new Date(Date.now() - 13_000).toISOString();
  const attemptJson = JSON.stringify({run_started_at: runStartedAt});
  const result = await runBudgetBehaviorTest(makeJobsPage(1933), false, attemptJson);
  assert.equal(result.code, 0, 'rerun with run_started_at must exit 0 (ok)');
  assert.doesNotMatch(result.stdout, /::error::/, 'rerun must not error');
  assert.match(result.stdout, /13s elapsed/, 'elapsed must be 13s from attempt start');
});

test('run budget: first run with run_started_at earlier than approval uses approval', async () => {
  // On a first run, run_started_at is before the approval. The effective start is the approval.
  const runStartedAt = new Date(Date.now() - 300_000).toISOString();
  const attemptJson = JSON.stringify({run_started_at: runStartedAt});
  const result = await runBudgetBehaviorTest(makeJobsPage(200), false, attemptJson);
  assert.equal(result.code, 0, 'first run must exit 0');
  assert.match(result.stdout, /200s elapsed/, 'elapsed must be 200s from approval, not run_started_at');
});


test('only the new pipelines run on the repository', () => {
  const others = fs.readdirSync(workflowDir).filter(file => !newWorkflowFiles.includes(file));
  assert.deepEqual(others, [], 'a workflow outside ci-pr-checks would run on every PR whatever changed');
  // ci-publish runs on push to main and workflow_dispatch;
  // cd-dev-pages runs on workflow_run (ci-publish completed on main) and workflow_dispatch;
  // ci-workflows also lints on PRs that change workflow files, without running those workflows;
  // ci-nightly runs on schedule and workflow_dispatch; all other ci-* workflows only run when called or dispatched.
  for (const file of newWorkflowFiles.filter(name => name !== 'ci-pr-checks.yml' && name !== 'ci-publish.yml' && name !== 'ci-nightly.yml' && name !== 'ci-workflows.yml' && name !== 'cd-dev-pages.yml' && !name.startsWith('cd-'))) {
    assert.deepEqual(
      Object.keys(load(file).on).sort(),
      ['workflow_call', 'workflow_dispatch'],
      `${file} must run only when called`
    );
  }
  assert.equal(
    load('ci-pr-checks.yml').on.pull_request,
    null,
    'a filter on a required workflow would leave its check pending forever'
  );
});

test('the regular web call uses every app-owned shard', () => {
  const call = load('ci-pr-checks.yml').jobs['apps-web'];
  assert.deepEqual(Object.keys(call.with).toSorted(), ['test_run']);
  assert.equal('smoke' in call.with, false, 'the regular web call uses the app-owned shard count');
});

test('the plan action and both plan jobs expose the same test-run outputs', () => {
  const action = parseYaml(fs.readFileSync(path.join(repoRoot, '.github/actions/plan/action.yml'), 'utf8'));
  const outputNames = ['ci_in_place_test_runs', 'ci_test_runs', 'prove_cd_test_runs'];
  for (const name of outputNames) {
    assert.equal(action.outputs[name]?.value, `\${{ steps.plan.outputs.${name} }}`);
  }
  assert.deepEqual(
    Object.keys(action.outputs).toSorted(),
    [...FOLDERS, 'image_matrix', ...outputNames, 'cd_test_runs', 'manual_test_runs', 'proofs_determined'].toSorted()
  );
  const text = fs.readFileSync(path.join(workflowDir, 'ci-pr-checks.yml'), 'utf8');
  assert.match(text, /outputs: &plan-outputs/);
  assert.match(text, /outputs: \*plan-outputs/);
});

test('PR planning forwards PR head through the plan action and ci-pr-checks wiring', () => {
  const action = parseYaml(fs.readFileSync(path.join(repoRoot, '.github/actions/plan/action.yml'), 'utf8'));
  assert.ok(action.inputs.head, 'plan action must expose a head input');
  const step = action.runs.steps.find(s => s.id === 'plan');
  assert.equal(step.env.PLAN_HEAD, '${{ inputs.head }}');
  assert.match(
    step.run,
    /node platform\/tools\/ci-plan\.mjs --base-ref "\$PLAN_BASE_REF" --head "\$PLAN_HEAD"/,
    'plan action must forward --head on the PR base-ref command'
  );
  assert.match(
    step.run,
    /node platform\/tools\/ci-plan\.mjs --base "\$PLAN_BASE" --head "\$PLAN_HEAD"/,
    'plan action must forward --head on the fallback base command'
  );

  const workflow = load('ci-pr-checks.yml');
  assert.equal(
    workflow.jobs.plan.env.PLAN_HEAD,
    '${{ github.event.pull_request.head.sha || github.sha }}',
    'ci-pr-checks must plan the PR head'
  );
  assert.equal(workflow.jobs.plan.steps[1].with.head, '${{ env.PLAN_HEAD }}');
});

test('the planner has an output on the plan job for every folder and every test-run selector', () => {
  const {plan} = load('ci-pr-checks.yml').jobs;
  assert.deepEqual(
    new Set(Object.keys(plan.outputs)),
    new Set([
      ...FOLDERS,
      'image_matrix',
      'ci_in_place_test_runs',
      'ci_test_runs',
      'cd_test_runs',
      'prove_cd_test_runs',
      'manual_test_runs',
      'proofs_determined'
    ])
  );
});

test('a release version of the browser image must say which Playwright is inside, and never changes', () => {
  const action = fs.readFileSync(path.join(repoRoot, '.github/actions/promote-browser-image/action.yml'), 'utf8');
  assert.match(action, /playwright\.version/);
  assert.match(action, /already exists/);
  const {jobs} = load('cd-browser-image.yml');
  assert.equal(environmentName(jobs.publish.environment), 'package-release');
  assert.equal(jobs['publish-test-run'].permissions.packages, 'read', 'a test run must be unable to publish');
});

test('browser jobs and local runs pin one image, whose version matches the repository\'s Playwright', () => {
  const readRoot = file => fs.readFileSync(path.join(repoRoot, file), 'utf8');
  const {version: playwright} = JSON.parse(readRoot('package-lock.json')).packages['node_modules/playwright'];
  const expected = new RegExp(`^ghcr\\.io/ivanov-gv/cg-map/browser-ci:${playwright.replaceAll('.', '\\.')}-r\\d+$`);
  const pins = new Set([readRoot('Makefile').match(/^ACT_IMAGE := (.+)$/m)[1]]);
  const browserJobs = {
    'ci-apps-web.yml': ['browser', 'browser-test-run'],
    'ci-apps-editor.yml': ['browser', 'browser-test-run'],
    'ci-apps-core-demo.yml': ['verify', 'verify-test-run']
  };
  for (const [file, names] of Object.entries(browserJobs)) {
    for (const name of names) {
      const {container} = load(file).jobs[name];
      pins.add(container.image);
      assert.equal(container.credentials?.password, '${{ github.token }}', `${file} ${name} could not pull a private image`);
    }
  }
  assert.equal(pins.size, 1, `every pin must match: ${[...pins].join(', ')}`);
  assert.match([...pins][0], expected);
});

test('web runs only tagged phone tests', () => {
  const {jobs} = load('ci-pr-checks.yml');
  const config = fs.readFileSync(path.join(repoRoot, 'apps/web/playwright.config.mjs'), 'utf8');

  assert.equal(jobs['apps-web'].with.phone_tests, undefined);
  assert.equal(load('ci-apps-web.yml').jobs.browser.env.E2E_PHONE, undefined);
  assert.match(config, /grep: \/@phone\/, grepInvert: \/@desktop\//);
});

test('ci-pr-checks forwards its phone mode to the editor call', () => {
  const {jobs} = load('ci-pr-checks.yml');
  assert.equal(jobs['apps-editor'].with.phone_tests, '${{ inputs.phone_tests || \'tagged\' }}');
});

test('the editor browser job forwards its phone mode to E2E_PHONE', () => {
  const {browser} = load('ci-apps-editor.yml').jobs;
  assert.equal(browser.env.E2E_PHONE, '${{ inputs.phone_tests }}');
});

test('the browser image runs the Node version the repository pins', () => {
  const pinnedVersion = fs.readFileSync(path.join(repoRoot, '.node-version'), 'utf8').trim();
  const dockerfile = fs.readFileSync(path.join(repoRoot, 'platform/browser-image/Dockerfile'), 'utf8');
  assert.equal(dockerfile.match(/^ARG NODE_VERSION=(.+)$/m)?.[1], pinnedVersion);
});

// Jobs reference an environment only when they read its variables or secrets. CI never releases, so those references
// suppress deployment records. Exception: the approval gate waits for manual approval.
const ENV_EXCEPTIONS = {
  'ci-pr-checks.yml': ['approval'],
};

test('ci-* production jobs reference dev only when they read vars.* or secrets.*', () => {
  for (const file of newWorkflowFiles.filter(name => name.startsWith('ci-'))) {
    const {jobs} = load(file);
    const exceptions = ENV_EXCEPTIONS[file] ?? [];
    for (const [name, job] of Object.entries(jobs)) {
      // Skip test-run twins, exceptions, and jobs that call other workflows
      if (name.endsWith('-test-run') || exceptions.includes(name) || job.uses) continue;
      const jobText = JSON.stringify(job);
      const readsVarsOrSecrets = /\$\{\{[^}]*\bvars\./.test(jobText) || /\$\{\{[^}]*\bsecrets\./.test(jobText);
      const environment = environmentName(job.environment);
      if (readsVarsOrSecrets) {
        assert.equal(environment, 'dev', `${file} ${name} reads vars/secrets but does not reference dev`);
      } else {
        assert.equal(environment, undefined, `${file} ${name} should not reference an environment but has ${environment}`);
      }
    }
  }
});

test('test-run twins always reference test-run', () => {
  for (const file of newWorkflowFiles) {
    const {jobs} = load(file);
    for (const [name, job] of Object.entries(jobs)) {
      if (!name.endsWith('-test-run')) continue;
      const environment = environmentName(job.environment);
      assert.equal(environment, 'test-run', `${file} ${name} must reference test-run`);
    }
  }
});

// CI never releases, so its jobs record no deployments. Each CD run records one, from the last job that changes
// the target: the package promoter, or the Pages deploy for cd-dev-pages.
const DEPLOYING_JOBS = {
  'cd-browser-image.yml': ['publish'],
  'cd-dev-pages.yml': ['deploy'],
  'cd-map-contracts.yml': ['publish'],
  'cd-map-core.yml': ['publish'],
  'cd-map-data.yml': ['publish']
};

test('at most one job per workflow records a deployment, and only CD releases do', () => {
  for (const file of newWorkflowFiles) {
    const deployingJobs = Object.entries(load(file).jobs)
      .filter(([, job]) => recordsDeployment(job))
      .map(([name]) => name);
    assert.deepEqual(deployingJobs, DEPLOYING_JOBS[file] ?? [], `${file} records deployments from ${deployingJobs}`);
  }
});

test('every test-run twin reads test-run secrets without recording a deployment', () => {
  for (const file of newWorkflowFiles) {
    for (const [name, job] of Object.entries(load(file).jobs)) {
      if (!name.endsWith('-test-run')) continue;
      assert.equal(job.environment?.deployment, false, `${file} ${name} must not record a deployment`);
    }
  }
});

// sparse-checkout must list one pattern per line; a space-separated list is one pattern that matches nothing.
// act cannot catch this because it copies the worktree instead of performing a sparse checkout.
function checkSparseCheckoutSteps(steps, relativePath, entryName) {
  for (const step of steps ?? []) {
    if (step.with?.['sparse-checkout'] !== undefined) {
      const value = step.with['sparse-checkout'];
      assert.equal(
        typeof value,
        'string',
        `${relativePath} ${entryName}: sparse-checkout must be a string`
      );
      const patterns = value.split('\n').map(pattern => pattern.trim()).filter(pattern => pattern.length > 0);
      for (const pattern of patterns) {
        assert.doesNotMatch(
          pattern,
          /\s/,
          `${relativePath} ${entryName}: sparse-checkout pattern must not contain spaces: "${pattern}"`
        );
      }
    }
  }
}

test('sparse-checkout inputs split into newline-separated patterns with no spaces', () => {
  const actionsDirectory = path.join(repoRoot, '.github/actions');
  const actionFiles = fs.readdirSync(actionsDirectory)
    .map(actionDirectory => path.join('.github/actions', actionDirectory, 'action.yml'));
  const allYamlPaths = [...newWorkflowFiles.map(file => path.join(workflowDir, file)), ...actionFiles.map(file => path.join(repoRoot, file))];
  for (const yamlPath of allYamlPaths) {
    const raw = fs.readFileSync(yamlPath, 'utf8');
    const parsed = parseYaml(raw);
    const relativePath = path.relative(repoRoot, yamlPath);
    // Workflows have jobs; composite actions have runs.steps — check both.
    const jobs = parsed.jobs ?? {};
    for (const [name, job] of Object.entries(jobs)) {
      checkSparseCheckoutSteps(job.steps, relativePath, name);
    }
    const actionRuns = parsed.runs;
    if (actionRuns?.steps) {
      checkSparseCheckoutSteps(actionRuns.steps, relativePath, 'runs');
    }
  }
});

test('ci-pr-checks gate sparse-checkout includes both required files', () => {
  const {gate} = load('ci-pr-checks.yml').jobs;
  const checkoutStep = gate.steps.find(
    step => step.uses?.startsWith('actions/checkout') && step.with?.['sparse-checkout']
  );
  assert.ok(checkoutStep, 'gate must have a checkout with sparse-checkout');
  const patterns = checkoutStep.with['sparse-checkout']
    .split('\n')
    .map(pattern => pattern.trim())
    .filter(pattern => pattern.length > 0);
  assert.ok(patterns.includes('.node-version'), 'gate sparse-checkout must include .node-version');
  assert.ok(patterns.includes('platform/tools/run-budget.mjs'), 'gate sparse-checkout must include platform/tools/run-budget.mjs');
});

test('cd-dev-pages extracts /site/ contents, not /usr/share/nginx/html', () => {
  const stepsText = JSON.stringify(load('cd-dev-pages.yml').jobs.find.steps);
  assert.match(stepsText, /\/site\/\./, 'must copy /site/ contents into pages-dist');
  assert.doesNotMatch(stepsText, /\/usr\/share\/nginx\/html/, 'must not reference nginx path');
});

test('platform/pages/Dockerfile uses FROM scratch and copies to /site', () => {
  const dockerfile = fs.readFileSync(path.join(repoRoot, 'platform/pages/Dockerfile'), 'utf8');
  assert.match(dockerfile, /FROM scratch/, 'must use FROM scratch');
  assert.match(dockerfile, /COPY \. \/site/, 'must copy build context to /site');
  assert.match(dockerfile, /CMD/, 'must have a CMD so docker create works');
  assert.doesNotMatch(dockerfile, /FROM nginx/, 'must not use nginx base');
});

test('ci-publish pages job does not use ${{ }} in run: blocks', () => {
  const {jobs} = load('ci-publish.yml');
  for (const step of jobs.pages.steps ?? []) {
    if (step.run) {
      assert.doesNotMatch(
        step.run,
        /\$\{\{[^}]*inputs\./,
        'pages step "' + step.name + '" must not use ${{ inputs.* }} in run:'
      );
    }
  }
});

test('cd-dev-pages find job does not use ${{ }} in run: blocks', () => {
  const {jobs} = load('cd-dev-pages.yml');
  for (const step of jobs.find.steps ?? []) {
    if (step.run) {
      assert.doesNotMatch(
        step.run,
        /\$\{\{/,
        'find step "' + step.name + '" must not use ${{ }} in run:'
      );
    }
  }
});

test('ci-publish pages-cleanup maps DEV_PAGES_PACKAGE and DEV_PAGES_VERSIONS_TO_KEEP from vars', () => {
  const {jobs} = load('ci-publish.yml');
  const cleanup = jobs['pages-cleanup'];
  assert.equal(cleanup.env.DEV_PAGES_PACKAGE, '${{ vars.DEV_PAGES_PACKAGE }}');
  assert.equal(cleanup.env.DEV_PAGES_VERSIONS_TO_KEEP, '${{ vars.DEV_PAGES_VERSIONS_TO_KEEP }}');
  // The step uses env vars, not hardcoded values
  const stepsText = JSON.stringify(cleanup.steps);
  assert.match(stepsText, /env\.DEV_PAGES_PACKAGE/);
  assert.match(stepsText, /env\.DEV_PAGES_VERSIONS_TO_KEEP/);
});

test('ci-publish pages-cleanup has a test-run twin with packages: read', () => {
  const {jobs} = load('ci-publish.yml');
  const twin = jobs['pages-cleanup-test-run'];
  assert.ok(twin, 'pages-cleanup-test-run must exist');
  assert.equal(environmentName(twin.environment), 'test-run');
  assert.equal(twin.permissions.packages, 'read', 'test-run cleanup must not write packages');
  assert.deepEqual(twin.steps, jobs['pages-cleanup'].steps, 'twin must share steps');
});

test('dev-pages cleanup explains why keeping the newest versions preserves the dev tag', () => {
  const text = fs.readFileSync(path.join(workflowDir, 'ci-publish.yml'), 'utf8');
  assert.match(text, /# Each publish moves :dev to the new image, and this job keeps the newest N versions/);
  assert.match(text, /cannot leave :dev dangling/, 'the comment must explain that the tagged version is retained');
});

test('publish-image action generalised with name, dockerfile, commit, skip_main_tag inputs', () => {
  const action = fs.readFileSync(path.join(repoRoot, '.github/actions/publish-image/action.yml'), 'utf8');
  assert.match(action, /name:/, 'must have name input');
  assert.match(action, /dockerfile:/, 'must have dockerfile input');
  assert.match(action, /commit:/, 'must have commit input');
  assert.match(action, /skip_main_tag:/, 'must have skip_main_tag input');
});

test('ci-publish pages job uses publish-image action with skip_main_tag', () => {
  const {jobs} = load('ci-publish.yml');
  const publishStep = jobs.pages.steps.find(s => s.uses?.includes('publish-image'));
  assert.ok(publishStep, 'pages must use publish-image action');
  assert.equal(publishStep.with.name, 'dev-pages');
  assert.equal(publishStep.with.skip_main_tag, 'true');
  // Dockerfile comes from the workflow checkout, not from source/.
  // Build context is the site/ directory, because the root .dockerignore excludes it otherwise.
  assert.equal(publishStep.with.dockerfile, 'platform/pages/Dockerfile', 'must use workflow checkout Dockerfile');
  assert.equal(publishStep.with.context, 'site', 'must use site/ as build context');
});

// Read the publish-image action definition to know which inputs are required.
const publishImageAction = parseYaml(
  fs.readFileSync(path.join(repoRoot, '.github/actions/publish-image/action.yml'), 'utf8')
);
const publishImageRequiredInputs = Object.entries(publishImageAction.inputs ?? {})
  .filter(([, input]) => input.required)
  .map(([name]) => name);

test('every publish-image caller passes all required inputs', () => {
  // Find all steps across all workflows that use the publish-image action.
  for (const file of newWorkflowFiles) {
    const {jobs} = load(file);
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        if (!step.uses?.includes('publish-image')) continue;
        for (const requiredInput of publishImageRequiredInputs) {
          assert.ok(
            step.with?.[requiredInput] !== undefined,
            `${file} ${jobName} publish-image step must pass required input ${requiredInput}`
          );
        }
      }
    }
  }
});

test('ci-publish pages job passes dev-pages name and commit from env', () => {
  const {jobs} = load('ci-publish.yml');
  const publishStep = jobs.pages.steps.find(s => s.uses?.includes('publish-image'));
  assert.ok(publishStep, 'pages must use publish-image action');
  assert.equal(publishStep.with.name, 'dev-pages', 'must pass the dev-pages image name');
  assert.equal(publishStep.with.commit, '${{ steps.commit.outputs.commit }}', 'must pass the validated commit');
  assert.equal(publishStep.with.repository, '${{ env.IMAGE_REPOSITORY }}', 'must use IMAGE_REPOSITORY');
  assert.equal(publishStep.with.token, '${{ github.token }}', 'must pass token');
});

test('ci-publish image job uses publish-image action without skip_main_tag', () => {
  const {jobs} = load('ci-publish.yml');
  const publishStep = jobs.image.steps.find(s => s.uses?.includes('publish-image'));
  assert.ok(publishStep, 'image must use publish-image action');
  assert.equal(publishStep.with.name, '${{ env.APP }}');
  assert.equal(publishStep.with.skip_main_tag, undefined, 'app images should not skip main tag');
});

// Run the publish-image action script with a stub docker to verify tag construction.
// The stub records docker build/push arguments for inspection.
const publishImageScript = publishImageAction.runs.steps[0].run;

async function runPublishImageAction(envVars) {
  const temporaryDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'publish-image-test-'));
  const logFile = path.join(temporaryDirectory, 'docker-calls.log');

  // Create a stub docker that records its arguments.
  const stubDocker = `#!/bin/bash
echo "$@" >> '${logFile}'
`;
  await fs.promises.writeFile(path.join(temporaryDirectory, 'docker'), stubDocker);
  await fs.promises.chmod(path.join(temporaryDirectory, 'docker'), 0o755);

  const env = {
    PATH: temporaryDirectory + ':' + process.env.PATH,
    HOME: temporaryDirectory,
    GITHUB_ACTOR: 'test-actor',
    GITHUB_STEP_SUMMARY: path.join(temporaryDirectory, 'summary'),
    ...envVars,
  };

  try {
    const result = await execFileAsync('bash', ['-c', publishImageScript], {env, cwd: temporaryDirectory});
    const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
    return {code: 0, stdout: result.stdout, stderr: result.stderr, calls};
  } catch (err) {
    const calls = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean) : [];
    return {code: err.code, stdout: err.stdout, stderr: err.stderr, calls};
  } finally {
    await fs.promises.rm(temporaryDirectory, {recursive: true, force: true});
  }
}

test('publish-image action tags dev-pages with the commit SHA, not github.sha', async () => {
  const result = await runPublishImageAction({
    IMAGE_NAME: 'dev-pages',
    IMAGE_REPOSITORY: 'ttl.sh/ivanov-gv-cg-map',
    DOCKERFILE: 'platform/pages/Dockerfile',
    COMMIT_SHA: '88563c2685eb6f28062525992dc9a10aca304752',
    REGISTRY_TOKEN: 'fake-token',
    SKIP_MAIN_TAG: 'true',
  });
  assert.equal(result.code, 0, 'action script should succeed: ' + result.stderr);

  // Find the docker build call and verify the tag.
  const buildCall = result.calls.find(c => c.startsWith('build'));
  assert.ok(buildCall, 'should have a docker build call');
  assert.match(
    buildCall,
    /--tag\s+ttl\.sh\/ivanov-gv-cg-map\/dev-pages:88563c2685eb6f28062525992dc9a10aca304752/,
    'build tag must be repository/dev-pages:COMMIT_SHA'
  );
  assert.match(buildCall, /--tag\s+ttl\.sh\/ivanov-gv-cg-map\/dev-pages:dev\b/, 'test runs push a moving dev tag too');
  assert.match(
    buildCall,
    /--label\s+org\.opencontainers\.image\.revision=88563c2685eb6f28062525992dc9a10aca304752\b/,
    'the image must carry the commit it was built from'
  );
  // Should not have a :main tag when skip_main_tag is true.
  assert.doesNotMatch(buildCall, /:main/, 'should not tag as main when skip_main_tag is true');

  // Both tags are pushed, including in a test run against the temporary registry.
  const pushCalls = result.calls.filter(call => call.startsWith('push'));
  assert.deepEqual(pushCalls.toSorted(), [
    'push ttl.sh/ivanov-gv-cg-map/dev-pages:88563c2685eb6f28062525992dc9a10aca304752',
    'push ttl.sh/ivanov-gv-cg-map/dev-pages:dev'
  ]);
});

test('publish-image action tags app images with both commit SHA and main', async () => {
  const result = await runPublishImageAction({
    IMAGE_NAME: 'web',
    IMAGE_REPOSITORY: 'ghcr.io/ivanov-gv/cg-map',
    DOCKERFILE: '',
    COMMIT_SHA: 'abc123def456',
    REGISTRY_TOKEN: 'fake-token',
    SKIP_MAIN_TAG: 'false',
  });
  assert.equal(result.code, 0, 'action script should succeed: ' + result.stderr);

  const buildCall = result.calls.find(c => c.startsWith('build'));
  assert.ok(buildCall, 'should have a docker build call');
  assert.match(
    buildCall,
    /--tag\s+ghcr\.io\/ivanov-gv\/cg-map\/web:abc123def456/,
    'build must include commit tag'
  );
  assert.match(
    buildCall,
    /--tag\s+ghcr\.io\/ivanov-gv\/cg-map\/web:main/,
    'build must include main tag for app images'
  );
  assert.match(buildCall, /--tag\s+ghcr\.io\/ivanov-gv\/cg-map\/web:dev\b/, 'build must also include dev');
  assert.match(
    buildCall,
    /--label\s+org\.opencontainers\.image\.revision=abc123def456\b/,
    'app images must carry their revision'
  );
  assert.deepEqual(
    result.calls.filter(call => call.startsWith('push')).toSorted(),
    [
      'push ghcr.io/ivanov-gv/cg-map/web:abc123def456',
      'push ghcr.io/ivanov-gv/cg-map/web:dev',
      'push ghcr.io/ivanov-gv/cg-map/web:main'
    ],
    'commit, dev and main tags are all pushed'
  );
});

test('publish-image action uses build context from context input', async () => {
  const result = await runPublishImageAction({
    IMAGE_NAME: 'dev-pages',
    IMAGE_REPOSITORY: 'ttl.sh/ivanov-gv-cg-map',
    DOCKERFILE: 'platform/pages/Dockerfile',
    COMMIT_SHA: '88563c2685eb6f28062525992dc9a10aca304752',
    REGISTRY_TOKEN: 'fake-token',
    SKIP_MAIN_TAG: 'true',
    BUILD_CONTEXT: 'site',
  });
  assert.equal(result.code, 0, 'action script should succeed: ' + result.stderr);

  const buildCall = result.calls.find(c => c.startsWith('build'));
  assert.ok(buildCall, 'should have a docker build call');
  assert.match(
    buildCall,
    /site$/,
    'build must use the context path from the context input'
  );
});

const browserImageScript = parseYaml(
  fs.readFileSync(path.join(repoRoot, '.github/actions/publish-browser-image/action.yml'), 'utf8')
).runs.steps[0].run;

async function runBrowserImageAction(repository, commit) {
  const temporaryDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'publish-browser-image-test-'));
  const logFile = path.join(temporaryDirectory, 'calls.log');
  const stub = `#!/bin/bash\necho "$@" >> '${logFile}'\n`;
  for (const name of ['docker', 'make']) {
    const pathToStub = path.join(temporaryDirectory, name);
    await fs.promises.writeFile(pathToStub, stub);
    await fs.promises.chmod(pathToStub, 0o755);
  }
  const env = {
    PATH: temporaryDirectory + ':' + process.env.PATH,
    HOME: temporaryDirectory,
    GITHUB_ACTOR: 'test-actor',
    GITHUB_STEP_SUMMARY: path.join(temporaryDirectory, 'summary'),
    IMAGE_REPOSITORY: repository,
    REGISTRY_TOKEN: 'fake-token',
    COMMIT_SHA: commit
  };
  try {
    await execFileAsync('bash', ['-c', browserImageScript], {env, cwd: temporaryDirectory});
    return fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
  } finally {
    await fs.promises.rm(temporaryDirectory, {recursive: true, force: true});
  }
}

test('publish-browser-image labels the image with its revision and pushes dev in any mode', async () => {
  const commit = 'abc123def456';
  for (const repository of ['ghcr.io/ivanov-gv/cg-map', 'ttl.sh/ivanov-gv-cg-map']) {
    const calls = await runBrowserImageAction(repository, commit);
    assert.ok(
      calls.includes(`-C platform browser-image IMAGE=${repository}/browser-ci:${commit} REVISION=${commit}`),
      `${repository}: make must receive the revision so the image is labelled`
    );
    assert.ok(
      calls.includes(`tag ${repository}/browser-ci:${commit} ${repository}/browser-ci:dev`),
      `${repository}: dev must point at the commit-tagged image`
    );
    assert.ok(calls.includes(`push ${repository}/browser-ci:${commit}`));
    assert.ok(calls.includes(`push ${repository}/browser-ci:dev`));
  }
});

test('browser-image make target labels the build only when a revision is supplied', async () => {
  const temporaryDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'browser-image-make-test-'));
  const logFile = path.join(temporaryDirectory, 'calls.log');
  const stub = `#!/bin/bash\necho "$@" >> '${logFile}'\n`;
  const dockerStub = path.join(temporaryDirectory, 'docker');
  await fs.promises.writeFile(dockerStub, stub);
  await fs.promises.chmod(dockerStub, 0o755);
  const run = async argumentsList => {
    await fs.promises.writeFile(logFile, '');
    await execFileAsync('make', ['-C', path.join(repoRoot, 'platform'), 'browser-image', ...argumentsList], {
      env: {...process.env, PATH: temporaryDirectory + ':' + process.env.PATH}
    });
    const build = fs.readFileSync(logFile, 'utf8').split('\n').find(call => call.startsWith('build'));
    assert.ok(build, 'the make target must build an image');
    return build;
  };
  try {
    assert.match(await run(['REVISION=abc123def456']), /--label org\.opencontainers\.image\.revision=abc123def456\b/);
    assert.doesNotMatch(await run([]), /--label/, 'local builds without a revision need no label');
  } finally {
    await fs.promises.rm(temporaryDirectory, {recursive: true, force: true});
  }
});

// Any job that checks out a non-default ref must keep local actions on the
// workflow's own checkout. The first checkout must have no ref; the one with
// ref must have a path. This prevents the root cause of #244 where checking
// out ref: <commit> resolved ./.github/actions to main's old versions.
test('ci-publish pages job keeps local actions on workflow checkout', () => {
  const {jobs} = load('ci-publish.yml');
  const pagesSteps = jobs.pages.steps;

  // Find all checkout steps
  const checkouts = pagesSteps
    .map((step, index) => ({step, index}))
    .filter(({step}) => step.uses?.startsWith('actions/checkout'));

  assert.ok(checkouts.length >= 2, 'pages must have at least two checkouts');

  // The first checkout must not have a ref (gets this branch's actions)
  const firstCheckout = checkouts[0].step;
  assert.equal(
    firstCheckout.with?.ref,
    undefined,
    'first checkout must not specify ref so local actions come from the workflow branch'
  );
  assert.equal(
    firstCheckout.with?.path,
    undefined,
    'first checkout must not specify path so actions are at the root'
  );

  // A checkout with ref must have a path (source subdirectory)
  const refCheckout = checkouts.find(({step}) => step.with?.ref !== undefined);
  assert.ok(refCheckout, 'pages must have a checkout with ref for the source commit');
  assert.ok(
    refCheckout.step.with?.path,
    'checkout with ref must have a path to avoid overwriting local actions'
  );
});

// Prove the pattern is necessary: if the first checkout had ref but no path,
// the local actions would resolve to the wrong commit.
test('ci-publish pages would fail with single checkout of non-default ref', () => {
  // This test verifies that the pages job does NOT use a single checkout
  // with ref but no path — the pattern that caused #244.
  const {jobs} = load('ci-publish.yml');
  const pagesSteps = jobs.pages.steps;
  const checkouts = pagesSteps.filter(step => step.uses?.startsWith('actions/checkout'));

  // Count checkouts that have ref but no path (the bad pattern)
  const badCheckouts = checkouts.filter(
    step => step.with?.ref !== undefined && step.with?.path === undefined
  );
  assert.equal(
    badCheckouts.length,
    0,
    'no checkout should have ref without path — this caused #244 (invalid tag ttl.sh/ivanov-gv-cg-map/:037f5e9...)'
  );
});

test('ci-publish test call plans what the PR changes, not everything', () => {
  const workflow = load('ci-publish.yml');
  const runAll = String(workflow.jobs.plan.env.RUN_ALL);
  assert.doesNotMatch(runAll, /inputs\.test_run/, 'test_run must not force run_all');
  assert.match(runAll, /inputs\.run_all/, 'run_all is controlled by the run_all input');

  const callInput = workflow.on.workflow_call.inputs.run_all;
  assert.equal(callInput.type, 'boolean');
  assert.equal(callInput.default, false, 'a reusable call should plan by diff unless asked to run all');

  const dispatchInput = workflow.on.workflow_dispatch.inputs.run_all;
  assert.equal(dispatchInput.type, 'boolean');
  assert.equal(dispatchInput.default, true, 'manual dispatch keeps the run-everything option');

  const env = workflow.jobs.plan.env;
  assert.equal(
    env.PLAN_BASE_REF,
    "${{ github.event_name == 'pull_request' && github.base_ref || '' }}",
    'a PR test call must plan against the current base branch, not a recorded base SHA'
  );
  assert.equal(
    env.PLAN_HEAD,
    "${{ github.event.pull_request.head.sha || github.sha }}",
    'a PR test call must plan the PR head, not the synthetic merge checkout'
  );
  assert.doesNotMatch(String(env.PLAN_BASE), /pull_request\.base\.sha/, 'stale PR base SHA must not be used');

  const planStep = workflow.jobs.plan.steps.find(step => step.uses === './.github/actions/plan');
  assert.equal(planStep.with.base, '${{ env.PLAN_BASE }}');
  assert.equal(planStep.with.base_ref, '${{ env.PLAN_BASE_REF }}');
  assert.equal(planStep.with.head, '${{ env.PLAN_HEAD }}', 'publish plan must forward PR head to the planner');
});
