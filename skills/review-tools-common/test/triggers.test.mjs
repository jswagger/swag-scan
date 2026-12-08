import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_EXCERPT_LINES, TRIGGER_AGENTS, describeReasons, findTriggers, languageOf, summarizeTriggers } from '../triggers.mjs';

/** A collector-shaped file: each entry is [side, text], all in one hunk unless a third item names another. */
const file = (path, lines, status = 'modified') => ({
  path,
  status,
  changes: lines.map(([side, text, hunk = 1], index) => ({ side, line: index + 1, text, hunk })),
});
const diff = (...files) => ({ files });
const ids = (list) => list.map((trigger) => trigger.id);

test('SS-130: a new C# controller action is a new endpoint for the Analyst and the Security Guard', () => {
  const found = findTriggers(diff(file('src/Api/Controllers/OrdersController.cs', [
    ['added', '[HttpGet("{id}")]'],
    ['added', 'public async Task<IActionResult> Get(int id)'],
    ['added', '{ return Ok(await _orders.Find(id)); }'],
  ])));
  assert.deepEqual(ids(found), ['new-endpoint']);
  assert.deepEqual(found[0].agents, ['analyst', 'security-guard']);
  assert.equal(found[0].label, 'new endpoint');
  assert.equal(found[0].file, 'src/Api/Controllers/OrdersController.cs');
  assert.deepEqual([found[0].startLine, found[0].endLine], [1, 3]);
  assert.equal(found[0].excerpt.length, 3);
});

test('SS-130: a minimal API route and a SignalR hub are new endpoints in any C# file', () => {
  const found = findTriggers(diff(file('src/Program.cs', [
    ['added', 'app.MapGet("/ping", () => "ok");'],
    ['added', 'app.MapHub<ChatHub>("/chat");'],
  ])));
  assert.deepEqual(ids(found), ['new-endpoint']);
});

test('SS-130: an edited route or signature is a changed endpoint, for the Security Guard only', () => {
  const found = findTriggers(diff(file('src/Api/Controllers/OrdersController.cs', [
    ['removed', '[HttpGet("{id}")]'],
    ['added', '[HttpGet("{orderId}")]'],
  ])));
  assert.deepEqual(ids(found), ['changed-endpoint']);
  assert.deepEqual(found[0].agents, ['security-guard']);
});

test('SS-130: any other code change inside a controller file is a changed action, for the Security Guard only', () => {
  const found = findTriggers(diff(file('src/Api/Controllers/OrdersController.cs', [
    ['removed', '    var total = items.Sum(i => i.Price);'],
    ['added', '    var total = items.Sum(i => i.Price * i.Quantity);'],
  ])));
  assert.deepEqual(ids(found), ['changed-action']);
  assert.deepEqual(found[0].agents, ['security-guard']);
  assert.deepEqual(findTriggers(diff(file('src/Services/Pricing.cs', [['added', '    var total = a + b;']]))), [], 'the same change outside a controller is not a trigger');
});

test('SS-130: adding, removing or changing an authorization attribute or filter is a trigger, including a removed one', () => {
  for (const [side, text] of [
    ['removed', '[Authorize(Roles = "Admin")]'],
    ['added', '[AllowAnonymous]'],
    ['added', 'app.MapGet("/x", Handler).RequireAuthorization("Admins");'],
    ['added', 'public class OwnerFilter : IAsyncAuthorizationFilter'],
    ['added', 'services.AddAuthorization(options => options.FallbackPolicy = null);'],
  ]) {
    const found = findTriggers(diff(file('src/Startup.cs', [[side, text]])));
    assert(ids(found).includes('auth-change'), `${side} ${text}`);
    assert(found.find((trigger) => trigger.id === 'auth-change').agents.every((id) => id === 'security-guard'));
  }
});

test('SS-130: an EF or LINQ query on user-scoped data is a trigger, including a user filter that was removed', () => {
  const chain = findTriggers(diff(file('src/Services/OrderService.cs', [
    ['added', 'var orders = await _context.Orders'],
    ['added', '    .Where(o => o.UserId == userId)'],
    ['added', '    .ToListAsync();'],
  ])));
  assert.deepEqual(ids(chain), ['user-data-access']);
  assert.deepEqual(chain[0].agents, ['security-guard']);

  const dropped = findTriggers(diff(file('src/Services/OrderService.cs', [
    ['removed', '    .Where(o => o.OwnerId == currentUserId)'],
    ['added', '    .Where(o => o.Status == "Open")'],
  ])));
  assert.deepEqual(ids(dropped), ['user-data-access']);

  assert.deepEqual(findTriggers(diff(file('src/Services/OrderService.cs', [['added', 'var open = await _context.Orders.Where(o => o.Status == "Open").ToListAsync();']]))), [], 'a query with no user scope is left to the leads');
});

test('SS-130: a new TypeScript route, Nest decorator, Next.js handler or tRPC procedure is a new endpoint', () => {
  const cases = [
    ['src/routes/users.ts', "router.get('/users/:id', handler);"],
    ['src/users.controller.ts', '@Post("orders")'],
    ['app/api/orders/route.ts', 'export async function POST(request: Request) {'],
    ['src/server/trpc.ts', 'list: protectedProcedure.query(async ({ ctx }) => ctx.db.order.findMany()),'],
  ];
  for (const [path, text] of cases) assert.deepEqual(ids(findTriggers(diff(file(path, [['added', text]])))), ['new-endpoint'], path);
});

test('SS-130: TypeScript auth changes and Prisma queries on user data are triggers', () => {
  assert(ids(findTriggers(diff(file('src/users.controller.ts', [['added', '@UseGuards(AuthGuard("jwt"))']])))).includes('auth-change'));
  assert(ids(findTriggers(diff(file('src/auth.ts', [['removed', "  await passport.authenticate('jwt', { session: false })(req, res, next);"]])))).includes('auth-change'));
  assert.deepEqual(ids(findTriggers(diff(file('src/orders.ts', [['added', 'const rows = await prisma.order.findMany({ where: { userId } });']])))), ['user-data-access']);
  assert.deepEqual(findTriggers(diff(file('src/cache.ts', [['added', 'cache.delete(userId);']]))), [], 'a Map or cache call is not a query');
});

test('SS-130: a new Flask, FastAPI or Django REST route, or a Django urls entry, is a new endpoint', () => {
  const cases = [
    ['app/views.py', '@app.route("/orders", methods=["POST"])'],
    ['app/views.py', '@router.post("/orders")'],
    ['app/views.py', '@api_view(["GET"])'],
    ['app/views.py', 'class OrderViewSet(viewsets.ModelViewSet):'],
    ['shop/urls.py', "    path('orders/', views.orders),"],
  ];
  for (const [path, text] of cases) assert.deepEqual(ids(findTriggers(diff(file(path, [['added', text]])))), ['new-endpoint'], `${path}: ${text}`);
});

test('SS-130: Python auth changes and ORM queries on user data are triggers', () => {
  for (const text of ['@login_required', 'permission_classes = [IsAuthenticated]', 'user: User = Depends(get_current_user)']) {
    assert(ids(findTriggers(diff(file('app/views.py', [['removed', text]])))).includes('auth-change'), text);
  }
  assert.deepEqual(ids(findTriggers(diff(file('app/views.py', [['added', 'orders = Order.objects.filter(user_id=request.user.id)']])))), ['user-data-access']);
  assert.deepEqual(findTriggers(diff(file('app/util.py', [['added', "uid = payload.get('user_id')"]]))), [], 'a dict lookup is not a query');
});

test('SS-130: in Swift, date and time handling, validation, limit comparisons and error paths go to the Analyst only', () => {
  const cases = {
    'swift-date-time': 'let cutoff = Calendar.current.startOfDay(for: Date())',
    'swift-validation': 'guard age >= 18 else { return false }',
    'swift-limit': 'if date <= deadline { return true }',
    'swift-error-path': 'throw OrderError.expired',
  };
  for (const [id, text] of Object.entries(cases)) {
    const found = findTriggers(diff(file('Sources/Order.swift', [['added', text]])));
    assert(ids(found).includes(id), `${id}: ${text}`);
    assert(found.every((trigger) => trigger.agents.length === 1 && trigger.agents[0] === 'analyst'), id);
  }
  assert.deepEqual(findTriggers(diff(file('Sources/Order.swift', [['added', 'let name = "Order"'], ['added', 'func build() -> Order { Order() }']]))), [], 'plain code and a return arrow are not triggers');
});

test('SS-130: findTriggers keeps only what an agent receives, and the Inspector receives none', () => {
  const change = diff(file('src/Api/Controllers/OrdersController.cs', [['added', '[HttpPost]'], ['added', '[Authorize]']]));
  assert.deepEqual(ids(findTriggers(change, { agent: 'analyst' })), ['new-endpoint']);
  assert.deepEqual(ids(findTriggers(change, { agent: 'security-guard' })).sort(), ['auth-change', 'new-endpoint']);
  assert.deepEqual(findTriggers(change, { agent: 'inspector' }), []);
  assert.deepEqual(TRIGGER_AGENTS, ['analyst', 'security-guard']);
});

test('SS-130: tests, deleted files, unsupported languages, comments and blank lines never trigger', () => {
  assert.deepEqual(findTriggers(diff(
    file('tests/OrdersControllerTests.cs', [['added', '[HttpGet]']]),
    file('src/orders.test.ts', [['added', "router.get('/x', h);"]]),
    file('tests/test_views.py', [['added', '@app.route("/x")']]),
    file('src/Api/Controllers/OrdersController.cs', [['removed', '[HttpGet]']], 'deleted'),
    file('src/main.go', [['added', 'http.HandleFunc("/x", h)']]),
    file('src/Api/Controllers/Notes.cs', [['added', '// [HttpGet] documented here'], ['added', '   ']]),
  )), []);
  assert.equal(languageOf('a.go'), undefined);
  assert.equal(languageOf('a.mjs'), 'typescript');
});

test('SS-130: findTriggers is deterministic and caps a long excerpt without losing the line range', () => {
  const lines = [['added', '[HttpGet]'], ...Array.from({ length: 100 }, (_, index) => ['added', `    var step${index} = ${index};`])];
  const change = diff(file('src/Api/Controllers/BigController.cs', lines));
  const found = findTriggers(change);
  assert.deepEqual(findTriggers(change), found);
  assert.equal(found[0].excerpt.length, MAX_EXCERPT_LINES);
  assert.equal(found[0].truncated, true);
  assert.deepEqual([found[0].startLine, found[0].endLine], [1, 101]);
});

test('SS-130: reasons are counted per kind and described in one short line', () => {
  const found = findTriggers(diff(
    file('src/Program.cs', [['added', 'app.MapGet("/a", A);', 1], ['added', 'x = 1;', 2], ['added', 'app.MapPost("/b", B);', 3]]),
    file('src/Startup.cs', [['added', '[Authorize]']]),
  ));
  const reasons = summarizeTriggers(found);
  assert.deepEqual(reasons.map((reason) => [reason.id, reason.count]), [['new-endpoint', 2], ['auth-change', 1]]);
  assert.equal(describeReasons(reasons), 'new endpoint (2), authorization or filter change');
});
