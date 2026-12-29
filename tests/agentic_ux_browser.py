"""Doc 23. Production bundle, disposable browser contexts and synthetic IPC only."""
from functools import partial
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright, expect
from browser_support import Quiet, Server, open_browser
from rollback_browser import MOCK as CHECKPOINTS
from workspace_browser import shot


MOCK = CHECKPOINTS + r"""
roster[1].busy=false;
window.turns=[];
window.decisions=[];
window.approvalPayloads=[];
window.clarifyAnswers=[];
window.cancels=0;
window.expansions=[];
const baseInvoke=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async (cmd,args={})=>{
  if(cmd==='respond_approval'){
    decisions.push(args.choice);
    approvalPayloads.push(args);
    if(window.rejectApproval) throw Error("synthetic rejection");
    return {alreadyResolved:!!window.staleApproval};
  }
  if(cmd==='respond_clarify'){
    clarifyAnswers.push(args);
    return {alreadyResolved:false};
  }
  if(cmd==='expand_local_context_refs') {
    expansions.push(args.filePaths);
    return {skippedNotices:[],resolvedLabels:[],appendedMarkdown:""};
  }
  if(cmd==='cancel_stream'){ cancels++; return; }
  if(cmd==='load_remote_session') return {sessionId:args.sessionId,
    readOnly:args.sessionId==='old',
    messages:args.sessionId==='old'?[{role:"assistant",content:window.answer}]:[]};
  if(cmd!=='send_message') return baseInvoke(cmd,args);
  const {payload:p,onEvent}=args;
  turns.push(p);
  const sessionId=p.sessionId||"demo-"+turns.length;
  window.emit=(type,data={})=>onEvent.onmessage({type,...data});
  window.approve=id=>emit('approval_requested',{runId:'run',approvalId:id,toolName:'terminal',commandPreview:'cargo test'});
  window.finish=(delta,output)=>{
    if(output) {
      for(const [name,params] of [['edit_file',{path:'src/a.ts'}],['terminal',{command:'cargo test'}]]) {
        emit('tool_call_started',{name,arguments:JSON.stringify(params),callId:name});
        emit('tool_call_finished',{callId:name,output:name==='terminal'?output:'ok'});
      }
    }
    emit('text_delta',{delta});
    emit('completed',{sessionId,runId:'run',incomplete:false,responseId:''});
    window.complete();
  };
  emit('started',{sessionId,runId:'run',responseId:''});
  await new Promise(resolve=>window.complete=resolve);
};
"""

PLAN = r"""## Storage migration

Review @.env and @src/main.rs before switching the configuration.

1. Isolate @diff by node and ensure every agent owns its working directory.
2. Preserve pending changes when switching between two conversations.
3. Validate @src/other.rs before publishing a summary with the new checks.
4. Run the checks and report the last successful build separately.

### Validation

```ts
const sample = "review sample";
```

| Name | Owner | Stage | Checks | State |
| --- | --- | --- | --- | --- |
| A\|B | Team | 1 | Tests | Ready |
"""


def check(page, url):
    page.add_init_script(MOCK)
    page.goto(url)
    page.evaluate("s=>window.answer=s", PLAN)
    page.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
    text = page.locator("main textarea")
    main = page.locator("main")
    text.evaluate("e=>window.original=e")
    press = page.keyboard.press

    def same():
        expect(text).to_have_count(1)
        assert text.evaluate("e=>e===window.original")

    def send(value):
        text.fill(value)
        text.press("Enter")

    def wait_turn(n):
        page.wait_for_function("n=>turns.length===n", arg=n)

    def select(locator):
        locator.scroll_into_view_if_needed()
        locator.evaluate("""el=>{
          const r=document.createRange();
          r.selectNodeContents(el);
          const s=getSelection();
          s.removeAllRanges(); s.addRange(r);
          el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
        }""")

    pill = page.locator("[data-plan-mode]")
    send("/plan")
    expect(pill).to_be_visible()
    assert not page.evaluate("turns.length")
    send("/plan native task")
    wait_turn(1)
    assert page.evaluate("turns[0].prompt") == "/plan native task"
    page.evaluate("finish('Ready')")
    expect(main).to_contain_text("Ready")
    send("/fast")
    expect(pill).to_have_count(0)
    press("Meta+Shift+p")
    expect(pill).to_be_visible()
    pill.click()
    press("Meta+k")
    page.get_by_text("切换先出方案模式", exact=True).click()
    expect(pill).to_be_visible()
    send("Design a migration")
    wait_turn(2)
    assert "<planning_mode_constraint>" in page.evaluate("turns[1].prompt")
    expect(main.locator("[data-user-bubble]").last).to_have_text("Design a migration")
    page.evaluate("emit('reasoning_delta',{delta:'**第一步：解析符号表**\\n'})")
    trace = main.locator("[data-trace-summary]").last
    expect(trace).to_contain_text("第一步")
    height = trace.bounding_box()["height"]
    page.evaluate("emit('reasoning_delta',{delta:'**第二步：校验沙箱边界**\\n'})")
    expect(trace).to_contain_text("第二步")
    assert trace.bounding_box()["height"] == height
    shot(page, "agentic-thinking")
    page.evaluate("finish(answer,'test result: ok')")
    card = main.locator("[data-walkthrough]").last
    expect(card).to_contain_text("变更 1 个文件")
    expect(card).to_contain_text("cargo test (通过)")
    card.get_by_text("变更 1 个文件", exact=False).click()
    expect(card).to_contain_text("src/a.ts")
    card.get_by_text("审查变更差异").click()
    rollback_dialog = page.get_by_role("dialog", name="文件检查点与安全回滚")
    expect(rollback_dialog).to_be_visible()
    expect(rollback_dialog).to_contain_text("当前检查点未找到 src/a.ts")
    press("Escape")
    expect(page.get_by_role("dialog")).to_have_count(0)
    send("/fast")
    send("/cwd /tmp/mock-project")
    expect(main.locator("[data-composer-card]")).to_contain_text("mock-project")
    print("AC-G04,06,07 plan commands and shortcut, live headline, verified diff review")

    table = main.locator("[data-table-block]")
    table.hover()
    table.get_by_text("复制 TSV").click()
    assert page.evaluate("navigator.clipboard.readText()") == "Name\tOwner\tStage\tChecks\tState\nA|B\tTeam\t1\tTests\tReady"
    table.get_by_text("复制 Markdown").click()
    assert page.evaluate("navigator.clipboard.readText()") == PLAN[PLAN.index("| Name"):].strip()
    shot(page, "agentic-table")
    send("Check again")
    wait_turn(3)
    table.hover()
    table.get_by_text("舒展宽表").click()
    modal = page.locator("body > dialog[data-expanded-table]")
    expect(modal.locator("th")).to_have_count(5)
    same()
    page.evaluate("emit('text_delta',{delta:'partial'})")
    expect(main).to_contain_text("partial")
    expect(modal).to_be_visible()
    shot(page, "agentic-expanded")
    press("Escape")
    expect(modal).to_have_count(0)
    steps = main.locator(".assistant-prose li")
    popover = page.locator("body > dialog[data-plan-popover]")

    def annotate(index):
        step = steps.nth(index)
        step.hover()
        step.locator("[data-annotate]").click()
        expect(popover).to_be_visible()
        same()

    annotate(0)
    popover.locator("input").fill("Review this step")
    page.evaluate("emit('text_delta',{delta:' continued'})")
    expect(main).to_contain_text("partial continued")
    expect(popover.locator("input")).to_have_value("Review this step")
    shot(page, "agentic-popover")
    press("Escape")
    expect(popover).to_have_count(0)
    assert not page.evaluate("cancels")
    page.evaluate("finish(' response','FAILED')")
    expect(main.locator("[data-verdict=issue]")).to_contain_text("存在异常")
    print("AC-G01,07,10,11 clipboard formats, native dialogs, streaming Esc and failed verification")

    prose = main.locator(".assistant-prose p").filter(has_text="@.env").first
    quote = page.locator("[data-quote-selection]")
    select(prose)
    expect(quote).to_be_visible()
    shot(page, "agentic-selection")
    quote.click()
    expect(text).to_be_focused()
    select(prose)
    press("Meta+'")
    chips = main.locator("[data-draft-quote]")
    expect(chips).to_have_count(1)
    select(main.locator(".assistant-prose pre.chat-code-scale").first)
    press("Meta+Shift+.")
    expect(chips).to_have_count(2)
    chips.last.click()
    expect(chips).to_have_count(1)
    select(main.locator(".assistant-prose pre.chat-code-scale").first)
    press("Meta+'")
    expect(chips).to_have_count(2)
    send("Explain this")
    wait_turn(4)
    prompt = page.evaluate("turns[3].prompt")
    assert prompt.count("<quoted_excerpt ") == 2 and "@.env" in prompt and "@src/main.rs" in prompt
    assert page.evaluate("turns[3].workingDir") == "/tmp/mock-project"
    expect(main.locator("[data-quoted-count]")).to_contain_text("引用 2")
    expect(main.locator("[data-user-bubble]").last).to_have_text("Explain this")
    expect(chips).to_have_count(0)
    page.evaluate("finish('Understood')")
    expect(main).to_contain_text("Understood")
    for i, comment in [(0, "Separate the node locks"), (2, "Check @src/third.rs too")]:
        annotate(i)
        popover.locator("input").fill(comment)
        popover.locator("input").press("Enter")
        expect(steps.nth(i).locator("[data-annotation]")).to_contain_text(comment)
    summary = main.locator("[data-review-summary]")
    expect(summary).to_contain_text("已添加 2 处逐段批注")
    expect(text).to_have_value("")
    assert page.evaluate("turns.length") == 4
    shot(page, "agentic-review")
    press("Meta+2")
    expect(summary).to_have_count(0)
    press("Meta+1")
    expect(summary).to_contain_text("已添加 2 处逐段批注")
    main.locator("[data-composer-card] button:has(svg.lucide-arrow-up)").click()
    wait_turn(5)
    prompt = page.evaluate("turns[4].prompt")
    for token in ["<inline_plan_annotations>", "Isolate @diff", "Validate @src/other.rs", "Separate the node locks", "@src/third.rs"]:
        assert token in prompt
    assert not page.evaluate("expansions")
    expect(summary).to_have_count(0)
    expect(main.locator("[data-annotated-count]")).to_contain_text("提交 2")
    page.evaluate("finish('Revised')")
    expect(main).to_contain_text("Revised")
    print("AC-G08,09 click and keyboard quotes, two notes, isolation, zero indirect file reads")

    press("Meta+b")
    coder = page.locator("nav [data-space=coder]")
    coder.click()
    history = page.get_by_title("Coder history", exact=True)
    history.click()
    expect(text).to_be_enabled()
    send("Agent work")
    wait_turn(6)
    row = page.locator("nav [data-thread]").filter(has=history)
    expect(coder).to_have_attribute("data-attention", "running")
    page.get_by_title("Desktop sample", exact=True).click()
    expect(text).to_be_disabled()
    expect(main.locator("[data-annotate]")).to_have_count(0)
    expect(page.get_by_title("Desktop sample", exact=True)).to_contain_text("只读")
    page.evaluate("approve('one')")
    for badge in [coder, row]:
        expect(badge).to_have_attribute("data-attention", "blocked")
    expect(coder.locator(".motion-safe\\:animate-pulse")).to_have_count(0)
    shot(page, "agentic-blocked")
    history.click()
    main.get_by_text("允许一次", exact=True).click()
    grants = main.locator("[data-session-grants]")
    expect(grants).to_have_count(0)
    page.evaluate("window.rejectApproval=true; approve('two')")
    main.get_by_text("本会话允许", exact=True).click()
    expect(page.get_by_text("审批没有送达", exact=False)).to_be_visible()
    expect(grants).to_have_count(0)
    page.evaluate("window.rejectApproval=false")
    press("s")
    expect(grants).to_contain_text("已授权: terminal")
    expect(page.get_by_text("审批没有送达", exact=False)).to_have_count(0)
    shot(page, "agentic-grant")
    page.get_by_title("Desktop sample", exact=True).click()
    expect(text).to_be_disabled()
    expect(grants).to_have_count(0)
    page.evaluate("finish('Background result')")
    for badge in [coder, row]:
        expect(badge).to_have_attribute("data-attention", "unread")
    shot(page, "agentic-unread")
    history.click()
    expect(main).to_contain_text("Background result")
    expect(page.locator("nav [data-attention=unread]")).to_have_count(0)
    same()
    assert page.evaluate("decisions") == ["once", "session", "session"]
    print("AC-G03,05 running, blocked, unread, visible read, no optimistic grant or read-only annotations")

    send("Review the migration checks")
    wait_turn(7)
    body = ("## Migration checks\n\n" + "Validate the next module before continuing.\n\n" * 36
            + "| Module | Status |\n| --- | --- |\n"
            + "".join(f"| Module {n} | Checked |\n" for n in range(1, 13))
            + "\nAll modules checked. Ready to run tests.")
    page.evaluate("delta => emit('text_delta', {delta})", body)
    feed = main.locator("[data-message-list]")
    end = main.get_by_text("All modules checked. Ready to run tests.", exact=True)
    expect(end).to_be_in_viewport()
    assert feed.evaluate("el => el.scrollHeight > 2 * el.clientHeight")
    page.evaluate("approve('late')")
    card = main.locator("[data-pending-approval]")
    expect(card).to_be_in_viewport(ratio=1)
    geometry = card.evaluate("""el => {
      const blocks = [...el.parentElement.querySelectorAll('.assistant-prose')];
      const table = el.parentElement.querySelector('[data-table-block]');
      const list = el.closest('[data-message-list]');
      const rect = el.getBoundingClientRect();
      return {
        chunks: blocks.length,
        follows: [...blocks, table].every(b => !!(b.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)),
        bodyBottom: Math.max(...blocks.map(b => b.getBoundingClientRect().bottom)),
        tableBottom: table.getBoundingClientRect().bottom,
        top: rect.top, bottom: rect.bottom, viewportBottom: list.getBoundingClientRect().bottom,
        distance: list.scrollHeight - list.clientHeight - list.scrollTop,
      };
    }""")
    assert geometry["chunks"] > 1, geometry
    assert geometry["follows"] and geometry["tableBottom"] <= geometry["bodyBottom"] <= geometry["top"], geometry
    assert geometry["bottom"] <= geometry["viewportBottom"] and abs(geometry["distance"]) <= 1, geometry
    print("Late approval after streamed table", geometry)
    shot(page, "agentic-approval-after-table")
    press("y")
    expect(card).to_have_count(0)
    trace = main.locator("[data-trace-summary]").last
    expect(trace).to_have_text("审批记录")
    assert trace.evaluate("(el, end) => !!(el.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING)",
                          end.element_handle())

    # While the reader is above the fold another request must not pull them back.
    feed.evaluate("el => el.scrollTop = 0")
    back = main.locator("[data-scroll-end]")
    expect(back).to_be_visible()
    page.evaluate("approve('detached')")
    expect(card).to_have_count(1)
    expect(card).not_to_be_in_viewport()
    expect(back.locator(".editor-dot")).to_be_visible()
    assert feed.evaluate("el => el.scrollTop") == 0
    back.click()
    expect(card).to_be_in_viewport(ratio=1)
    press("n")
    expect(card).to_have_count(0)
    page.evaluate("finish(' Done.')")
    expect(main).to_contain_text("Ready to run tests. Done.")
    trace.click()
    archive = main.locator(".trace-collapse-grid[data-expanded=true]").last
    expect(archive).to_contain_text("已允许一次：terminal")
    expect(archive).to_contain_text("已拒绝：terminal")
    assert page.evaluate("decisions.slice(-2)") == ["once", "deny"]
    same()
    print("Late approval follows the answer, respects manual scrolling and archives both decisions")

    # Multi-approval queue, batch routine checkboxes with `include`, cross-session shortcut isolation,
    # already_resolved reconciliation, and clarify.request / clarify.respond banner.
    send("Batch jobs and clarify")
    wait_turn(8)
    page.evaluate("""() => {
      emit('approval_requested', {
        runId: 'run', approvalId: 'ap_batch', toolName: 'cronjob',
        commandPreview: 'Create 2 scheduled routines', choices: ['once', 'deny'],
        jobs: [
          { index: 1, name: '晨检', summary: '0 9 * * *' },
          { index: 2, name: '晚报', summary: '0 18 * * *' },
        ],
      });
      emit('approval_requested', {
        runId: 'run', approvalId: 'ap_queued', toolName: 'browser',
        commandPreview: 'https://example.com', choices: ['once', 'session', 'deny'],
      });
    }""")
    expect(card).to_contain_text("另有 1 项待确认")
    expect(card.locator("input[type='checkbox']")).to_have_count(2)
    prior_count = page.evaluate("approvalPayloads.length")
    page.get_by_title("Desktop sample", exact=True).click()
    press("y")
    assert page.evaluate("approvalPayloads.length") == prior_count
    history.click()
    card.locator("input[type='checkbox']").nth(1).click()
    card.get_by_text("允许一次", exact=True).click()
    page.wait_for_function("n => approvalPayloads.length === n + 1", arg=prior_count)
    assert page.evaluate("approvalPayloads.at(-1).include") == [1]
    expect(card).to_contain_text("https://example.com")
    expect(card.locator("[data-approval-queued]")).to_have_count(0)
    page.evaluate("window.staleApproval = true")
    press("s")
    expect(card).to_have_count(0)
    expect(grants).not_to_contain_text("browser")
    page.evaluate("window.staleApproval = false")

    page.evaluate("""emit('clarify_requested', {
      runId: 'run', promptId: 'cl_utf8', question: '请选择目标编码格式', choices: ['UTF-8', 'GBK']
    })""")
    clarify_card = main.locator("[data-pending-clarify]")
    expect(clarify_card).to_be_visible()
    expect(clarify_card).to_contain_text("请选择目标编码格式")
    expect(main.get_by_text("正在生成…", exact=True)).to_have_count(0)
    same()
    clarify_card.get_by_role("button", name="UTF-8").click()
    expect(clarify_card).to_have_count(0)
    assert page.evaluate("clarifyAnswers.at(-1)?.answer") == "UTF-8"
    page.evaluate("finish(' All settled.')")
    expect(main).to_contain_text("All settled.")
    same()
    print("Multi-approval queue, batch jobs include, shortcut isolation and clarify banner")


if __name__ == "__main__":
    handler = partial(Quiet, directory=str(Path(__file__).resolve().parents[1] / "dist"))
    with Server(("127.0.0.1", 0), handler) as server, sync_playwright() as pw, open_browser(pw) as browser:
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/"
        day = browser.new_page()
        day.add_init_script(MOCK + "window.dayZero=true;")
        day.goto(url)
        day.wait_for_function("records.some(r=>r.cmd==='fetch_sessions_page')")
        expect(day.locator("nav,main header button:visible")).to_have_count(0)
        expect(day.locator("main textarea")).to_have_count(1)
        day.close()
        page = browser.new_page(viewport={"width": 1210, "height": 860}, permissions=["clipboard-read", "clipboard-write"])
        page.set_default_timeout(5000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        check(page, url)
        assert not errors, errors
