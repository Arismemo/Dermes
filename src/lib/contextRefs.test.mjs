import test from "node:test";
import assert from "node:assert/strict";
import { mentionTokenBeforeCaret, completeMentionToken, extractWorkspaceRefTokens, isSecretRelativePath, mergeMentions } from "./contextRefs.ts";
import { refreshedMessages } from "./sessionHistory.ts";
import { skillHintOf } from "./composerInput.ts";

test("directory completion continues at the same caret and slash avoids skill prefix", () => {
  for (const value of ["name@domain.com","https://host/@diff","@../","@/etc"]) assert.equal(mentionTokenBeforeCaret(value,value.length),null);
  const dir = completeMentionToken("看 @sr 后文",5,"src/components",true);
  assert.equal(dir.text,"看 @src/components/ 后文");
  assert.deepEqual(mentionTokenBeforeCaret(dir.text,dir.caret),{start:2,query:"src/components/",isPathQuery:true});
  assert.equal(completeMentionToken(dir.text,dir.caret,"src/components/X.ts").text,"看 @src/components/X.ts  后文");
  assert.equal(skillHintOf("@src/App.tsx",[{name:"src"}]),null);
});
test("extract only complete allowed paths and deduplicate, ignore addresses, bots and skills", () => {
  for(const p of ["/tmp/x","../x","a/../x","src/.Env","a/.env.production","a/KEY.pem","a/id_rsa","x.key",".git/config","build/a","a\\b"]) assert.ok(isSecretRelativePath(p));
  assert.deepEqual(extractWorkspaceRefTokens("a@b.io http://a/@test @coder @SKILL @src/App.tsx， @diff @git-diff @src/App.tsx @.env.example @.env @a.pem @../x @folder/ @file:.env",new Set(["coder"]),new Set(["skill"])),
    {includeGitDiff:true,filePaths:["src/App.tsx",".env.example","folder/"]});
});
test("popover reserves space for files and diff within ten candidates", () => {
  const items=mergeMentions(Array.from({length:9},(_,i)=>({kind:i<5?"bot":"skill",name:String(i)})),"",
    [".env","x","src/","file","file2"].map(relativePath=>({relativePath,isDir:relativePath.endsWith("/")})),new Set());
  assert.equal(items.length,10);
  assert.deepEqual(items.slice(-3).map(v=>v.name),["diff","x","src/"]);
});
test("API re-open removes a partial context and gateway re-open restores literal mentions", () => {
  const content='看 @diff\n\n<context_ref dermes="diff">\n<context_git_diff>\nsecret';
  const messages=refreshedMessages([], [{role:"user",content},{role:"user",content:"看 @\u2060diff"}]);
  assert.deepEqual(messages[0].contextRefs,["diff"]);
  assert.ok(messages.every(m=>m.content==="看 @diff"));
  assert.ok(!JSON.stringify(messages).includes("secret"));
});
