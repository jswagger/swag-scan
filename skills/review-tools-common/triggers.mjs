// Always-review triggers (SS-130). The scripts' leads come from patterns, and a pattern can miss a change that still
// deserves a model's eye: a new endpoint, a changed authorization rule, a query on one user's data. A trigger is a
// change of that kind. It sends its diff to the agent whatever the leads say, so "0 leads" never means "nobody looked
// at a new endpoint". Scripts only: this reads the collector's diff JSON, costs no model tokens and changes no files.
//
//   Analyst        new endpoints (C#, TypeScript/JavaScript, Python), and in Swift new or changed validation, date and
//                  time handling, limit or cutoff comparisons and error paths
//   Security Guard new endpoints, changed endpoints and controller actions, authorization or filter changes, and
//                  queries on user-scoped data
//   Inspector      none: style and tidiness are not worth a model run on their own
//
// Usage (library): findTriggers(diff, { agent }) -> [{ id, label, agents, file, language, startLine, endLine, excerpt }]

export const TRIGGER_AGENTS = ['analyst', 'security-guard'];
export const MAX_EXCERPT_LINES = 60;

const LANGUAGES = {
  csharp: /\.cs$/i,
  typescript: /\.(?:[cm]?[jt]s|[jt]sx)$/i,
  python: /\.py$/i,
  swift: /\.swift$/i,
};

export function languageOf(path) {
  return Object.keys(LANGUAGES).find((language) => LANGUAGES[language].test(path));
}

// Test code is not an endpoint a user can reach, so it never triggers a review.
const TEST_PATH = /(?:^|[\\/])(?:tests?|__tests__|specs?|\w+\.tests?)[\\/]|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:Tests?|Spec)\.(?:cs|swift)$|(?:^|[\\/])test_[^\\/]+\.py$|_test\.py$/i;

/** One line of code, not blank and not only a comment. */
function isCode(text, language) {
  const line = text.trim();
  if (!line) return false;
  if (language === 'python') return !line.startsWith('#');
  return !/^(?:\/\/|\/\*|\*)/.test(line);
}

// Words that say a query or a rule is about one user's, tenant's or account's data.
const SCOPE = /(?:user|owner|tenant|account|customer|org|organization|member|employee)_?id\b|\bcreated_?by\b|\bcurrent_?user\b|\bUser\.(?:Identity|Claims|FindFirst|IsInRole)\b|\bClaimTypes\b|\bGetUserId\b|\brequest\.user\b/i;

// What each language counts as an endpoint, an authorization change or a data query. Every pattern is tested on one line.
const RULES = {
  csharp: {
    endpoint: [
      /^\s*\[\s*(?:Http(?:Get|Post|Put|Delete|Patch|Head|Options)|Route|AcceptVerbs)\b/,
      /\.\s*Map(?:Get|Post|Put|Delete|Patch|Methods)\s*\(/,
      /\.\s*MapHub\s*</,
    ],
    controllerPath: /(?:^|[\\/])Controllers?[\\/]|Controller\.cs$/i,
    actionSignature: /^\s*public\s+(?:virtual\s+|override\s+)?(?:async\s+)?(?:Task<.+?>|Task|IActionResult|ActionResult(?:<.+?>)?)\s+\w+\s*\(/,
    auth: /\[\s*(?:Authorize|AllowAnonymous|ServiceFilter|TypeFilter)\b|\bI(?:Async)?(?:Authorization|Action|Resource|Result|Exception|Page|Endpoint)Filter\b|\bAuthorizeFilter\b|\.\s*(?:RequireAuthorization|AllowAnonymous|RequireRole|RequireClaim)\s*\(|\bAuthorizationPolicy\b|\bAuthorizationHandler\b|\bIAuthorizationRequirement\b|\b(?:AddAuthorization|AddAuthentication|UseAuthorization|UseAuthentication|FallbackPolicy)\b/,
    dataSource: /\b_?(?:db|dbContext|context|ctx|dataContext)\w*\b|\bDbSet<|\.\s*Set<|\.\s*(?:FromSql\w*|ExecuteSql\w*|ExecuteUpdate|ExecuteDelete)\s*\(/i,
    dataCall: /\.\s*(?:Where|First\w*|Single\w*|Find\w*|Include|ThenInclude|ToList\w*|Any\w*|Count\w*|FromSql\w*|ExecuteSql\w*|ExecuteUpdate|ExecuteDelete)\s*[(<]/,
  },
  typescript: {
    endpoint: [
      /\b(?:app|router|server|api|fastify|route|routes|\w*Router)\s*\.\s*(?:get|post|put|patch|delete|all|options|head)\s*\(\s*['"`/]/,
      /\.\s*route\s*\(\s*['"`/]/,
      /^\s*@(?:Get|Post|Put|Patch|Delete|All|Options|Head|Controller)\s*\(/,
      /\b\w*[Pp]rocedure\b[^;]*\.\s*(?:query|mutation)\s*\(/,
    ],
    // Next.js: a route handler file exports one function per HTTP method, an API route exports a handler.
    routeFile: /(?:^|[\\/])(?:app[\\/](?:.+[\\/])?route|pages[\\/]api[\\/].+)\.[cm]?[jt]sx?$/,
    routeExport: /\bexport\s+(?:async\s+)?(?:function\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|handler)\b|const\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|default\b)/,
    auth: /@(?:UseGuards|Roles|Public|Authorize|Auth)\s*\(|\b(?:canActivate|AuthGuard)\b|\bpassport\s*\.\s*authenticate\s*\(|\b(?:requireAuth\w*|ensureAuth\w*|isAuthenticated|authenticate\w*|authorize\w*|checkAuth\w*|verifyToken|verifyJwt|requireRole\w*|requirePermission\w*|hasPermission|hasRole|withAuth|getServerSession)\b|\bjwt\s*\.\s*verify\s*\(/,
    dataSource: /\b(?:prisma|db|knex|sequelize|mongoose|em|repository|repo|manager|supabase|drizzle|\w+Model|\w+Repository)\b[\w.]*\s*\.\s*(?:find\w*|update\w*|delete\w*|upsert|create\w*|select|from|where|query|raw|execute|insert|aggregate|count)\s*\(|\.\s*createQueryBuilder\s*\(|\$queryRaw\w*/i,
    dataCall: /\.\s*(?:where|findMany|findUnique|findFirst|findOne|findBy\w*|findOneBy\w*|upsert|updateMany|deleteMany|createQueryBuilder)\s*\(/,
  },
  python: {
    endpoint: [
      /^\s*@\s*(?:\w+\.)+(?:route|get|post|put|patch|delete|api_route|websocket)\s*\(/,
      /^\s*@\s*(?:api_view|action)\s*\(/,
      /^\s*class\s+\w+\s*\(.*\b(?:APIView|ViewSet|ModelViewSet|GenericAPIView|GenericViewSet|ReadOnlyModelViewSet)\b/,
    ],
    // Django: a route is a path() or url() call in a urls file.
    routeFile: /(?:^|[\\/])urls\w*\.py$/,
    routeCall: /\b(?:path|re_path|url)\s*\(\s*r?['"]/,
    auth: /@\s*(?:login_required|permission_required|user_passes_test|jwt_required|csrf_exempt|requires_auth|roles_required|require_\w+)\b|\b(?:permission_classes|authentication_classes|IsAuthenticated|IsAdminUser|AllowAny|BasePermission|has_permission|has_object_permission|OAuth2PasswordBearer|HTTPBearer)\b|\bDepends\s*\(\s*\w*(?:auth|user|permission)\w*|\bSecurity\s*\(/i,
    dataSource: /\.objects\b|\b(?:session|db|conn|cursor|cur)\s*\.\s*(?:query|execute|get|scalars?|add|delete|merge)\s*\(|\bget_object_or_404\s*\(|\.\s*raw\s*\(/,
    dataCall: /\.\s*(?:filter\w*|exclude|raw|annotate)\s*\(|\b(?:select|update|delete|insert)\s*\(/,
  },
  swift: {
    dateTime: /\b(?:Date\s*\(|Calendar\b|DateComponents\b|TimeZone\b|DateFormatter\b|ISO8601DateFormatter\b|DateInterval\b|Date\.now\b)|\bstartOfDay\b|\.\s*(?:timeIntervalSince\w*|addingTimeInterval|isDate|dateComponents)\s*\(|\.\s*date\s*\(\s*(?:byAdding|from)/,
    validationName: /\b(?:validat\w*|isValid\w*|isAllowed|isEligible|isExpired|sanitiz\w*|verify\w*|ensure\w*|require\w*|precondition\w*)\b/i,
    limitWord: /\b(?:cutoff|deadline|limit|threshold|max\w*|min\w*|expir\w*|before|after|until|boundary|inclusive|exclusive|range|within)\b/i,
    comparison: /<=|>=|==|!=|\.\.\.|\.\.<|(?<![-=!<>])[<>](?![<>=])|\.contains\s*\(|\b(?:isBefore|isAfter)\b|\.compare\s*\(/,
    errorPath: /\bthrows?\b|\brethrows\b|\bcatch\b|\btry[?!]|\bResult\s*<|\.failure\b|\bfatalError\b|\bNSError\b|\bLocalizedError\b/,
  },
};

const LABELS = {
  'new-endpoint': 'new endpoint',
  'changed-endpoint': 'changed endpoint',
  'changed-action': 'changed controller action',
  'auth-change': 'authorization or filter change',
  'user-data-access': 'query on user-scoped data',
  'swift-date-time': 'date or time handling',
  'swift-validation': 'validation',
  'swift-limit': 'comparison against a limit or cutoff',
  'swift-error-path': 'error-handling path',
};

/** Which agents each trigger sends the diff to. */
const ROUTES = {
  'new-endpoint': ['analyst', 'security-guard'],
  'changed-endpoint': ['security-guard'],
  'changed-action': ['security-guard'],
  'auth-change': ['security-guard'],
  'user-data-access': ['security-guard'],
  'swift-date-time': ['analyst'],
  'swift-validation': ['analyst'],
  'swift-limit': ['analyst'],
  'swift-error-path': ['analyst'],
};

export const TRIGGER_IDS = Object.keys(LABELS);
export const labelFor = (id) => LABELS[id] ?? id;

const count = (lines, patterns) => lines.filter((line) => patterns.some((pattern) => pattern.test(line.text))).length;

/** The changes of one file, grouped by the hunk they came from. */
function hunksOf(file) {
  const groups = new Map();
  for (const change of file.changes ?? []) {
    if (!groups.has(change.hunk)) groups.set(change.hunk, []);
    groups.get(change.hunk).push(change);
  }
  return [...groups.values()];
}

/** The ids of the triggers one hunk raises. `added` and `removed` hold only lines of code (no blanks or comments). */
function triggersForHunk({ language, path, added, removed }) {
  const rules = RULES[language];
  const ids = new Set();
  const both = [...added, ...removed];

  if (language === 'swift') {
    // Swift has no endpoint rules: only new logic counts, so only added lines are read.
    for (const line of added) {
      const text = line.text;
      if (rules.dateTime.test(text)) ids.add('swift-date-time');
      const guarded = /^\s*guard\b/.test(text) && rules.comparison.test(text);
      if (rules.validationName.test(text) || guarded) ids.add('swift-validation');
      const bare = text.replace(/->/g, ' ').replace(/<[A-Z]\w*(?:,\s*\w+)*>/g, ' ');
      if (rules.limitWord.test(bare) && rules.comparison.test(bare)) ids.add('swift-limit');
      if (rules.errorPath.test(text)) ids.add('swift-error-path');
    }
    return ids;
  }

  const patterns = rules.endpoint ?? [];
  let endpointAdded = count(added, patterns);
  let endpointRemoved = count(removed, patterns);
  if (rules.routeFile?.test(path)) {
    if (rules.routeExport) {
      endpointAdded += added.filter((line) => rules.routeExport.test(line.text)).length;
      endpointRemoved += removed.filter((line) => rules.routeExport.test(line.text)).length;
    }
    if (rules.routeCall) {
      endpointAdded += added.filter((line) => rules.routeCall.test(line.text)).length;
      endpointRemoved += removed.filter((line) => rules.routeCall.test(line.text)).length;
    }
  }
  const controllerFile = language === 'csharp' && rules.controllerPath.test(path);
  if (controllerFile) {
    endpointAdded += added.filter((line) => rules.actionSignature.test(line.text)).length;
    endpointRemoved += removed.filter((line) => rules.actionSignature.test(line.text)).length;
  }
  // More endpoint lines than before means a route was added; the same number means one was edited (a route template,
  // a verb, a signature). Removing a route is not a trigger: Bug Hunter's removed-code rules already look at that.
  if (endpointAdded > endpointRemoved) ids.add('new-endpoint');
  else if (endpointAdded > 0) ids.add('changed-endpoint');
  else if (controllerFile) ids.add('changed-action'); // any other change inside a controller file

  if (both.some((line) => rules.auth.test(line.text))) ids.add('auth-change');

  // A data query counts when the same change also names a user, tenant or owner: it touches data one caller must not see
  // in another's hands. Removed lines count too, because dropping a "where user id =" filter is the case that matters most.
  // The query is a data source plus a query call in the hunk, or one line that is both a query call and a scope.
  const touchesData = (both.some((line) => rules.dataSource.test(line.text)) && both.some((line) => rules.dataCall.test(line.text)))
    || both.some((line) => rules.dataCall.test(line.text) && SCOPE.test(line.text));
  if (touchesData && both.some((line) => SCOPE.test(line.text))) ids.add('user-data-access');

  // A hunk that is a new endpoint is not also reported as a changed action: one reason per kind is enough.
  if (ids.has('new-endpoint') || ids.has('changed-endpoint')) ids.delete('changed-action');
  return ids;
}

/**
 * The triggers raised by a collector diff (the JSON that collect-diff.mjs writes). Pure and deterministic: the same diff
 * gives the same list. Pass `agent` to keep only the triggers that send the diff to that agent.
 */
export function findTriggers(diff, { agent } = {}) {
  const found = [];
  for (const file of diff?.files ?? []) {
    if (file.status === 'deleted') continue;
    const language = languageOf(file.path);
    if (!language || TEST_PATH.test(file.path)) continue;
    for (const hunk of hunksOf(file)) {
      const code = (change) => isCode(change.text, language);
      const added = hunk.filter((change) => change.side === 'added' && code(change));
      const removed = hunk.filter((change) => change.side === 'removed' && code(change));
      if (!added.length && !removed.length) continue;
      for (const id of triggersForHunk({ language, path: file.path, added, removed })) {
        const agents = ROUTES[id];
        if (agent && !agents.includes(agent)) continue;
        const shown = hunk.filter(code);
        const lines = shown.map((change) => change.line);
        found.push({
          id,
          label: LABELS[id],
          agents,
          file: file.path,
          language,
          startLine: Math.min(...lines),
          endLine: Math.max(...lines),
          excerpt: shown.slice(0, MAX_EXCERPT_LINES).map((change) => ({ side: change.side, line: change.line, text: change.text })),
          truncated: shown.length > MAX_EXCERPT_LINES,
        });
      }
    }
  }
  return found;
}

/** One entry per trigger kind, in the order they were first found: `[{ id, label, count }]`. */
export function summarizeTriggers(triggers) {
  const byId = new Map();
  for (const trigger of triggers) {
    const entry = byId.get(trigger.id) ?? { id: trigger.id, label: trigger.label ?? labelFor(trigger.id), count: 0 };
    entry.count += 1;
    byId.set(trigger.id, entry);
  }
  return [...byId.values()];
}

/** "new endpoint, query on user-scoped data (2)": the reasons, for one line of the summary or the report. */
export function describeReasons(reasons) {
  return reasons.map((reason) => `${reason.label}${reason.count > 1 ? ` (${reason.count})` : ''}`).join(', ');
}
