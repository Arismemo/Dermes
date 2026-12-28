import test from "node:test";
import assert from "node:assert/strict";
import { buildSlashCatalog, filterSlashCatalog, extractLeadingSlashQuery, completeOnEnter } from "./slashCatalog.ts";
const catalog = buildSlashCatalog({isGateway:false, botCount:1, isCanonicalBotChat:false});
const first = text => filterSlashCatalog(catalog, text.slice(1))[0];

test("Only a single leading token at the caret can show the catalog", () => {
  for (const s of ["/usr/bin","看看 /etc"," /","/cwd ","/x.y","/m\n","//"]) assert.equal(extractLeadingSlashQuery(s,s.length), null);
  assert.equal(extractLeadingSlashQuery("/RO",2), null);
  assert.equal(extractLeadingSlashQuery("/RO",3), "ro");
  assert.equal(extractLeadingSlashQuery("/",1), "");
  assert.equal(first("/ro").command,"/rollback");
  assert.match(first("/ro").disabledReason,/Gateway/);
  assert.match(first("/group").title,/2/);
  assert.ok(first("/cw").argPlaceholder);
  assert.equal(first("/fast").command, "/fast");
});

test("Exact aliases, bare slash, compact and paths never become the first suggestion on Enter", () => {
  for (const text of ["/","/new","/memory","/roundtable","/m","/compact","/cwd","/dir","/plan","/fast"]) {
    assert.equal(completeOnEnter(text,first(text),false),false,text);
    assert.equal(completeOnEnter(text,first(text),true),true,text);
  }
  assert.equal(completeOnEnter("/cw",first("/cw"),false),true);
  assert.equal(first("/usr"),undefined);
});
