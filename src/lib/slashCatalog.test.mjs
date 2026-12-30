import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSlashCatalog,
  buildThemeOptionsCatalog,
  completeOnEnter,
  extractLeadingSlashQuery,
  extractThemeSubQuery,
  filterSlashCatalog,
  rankThemeOptions,
} from "./slashCatalog.ts";

const catalog = buildSlashCatalog({isGateway:false, botCount:1, isCanonicalBotChat:false});
const first = text => filterSlashCatalog(catalog, text.slice(1))[0];

test("Only a single leading token at the caret can show the catalog", () => {
  for (const s of ["/usr/bin","看看 /etc"," /","/cwd ","/x.y","/m\n","//"]) assert.equal(extractLeadingSlashQuery(s,s.length), null);
  assert.equal(extractLeadingSlashQuery("/RO",2), null);
  assert.equal(extractLeadingSlashQuery("/RO",3), "ro");
  assert.equal(extractLeadingSlashQuery("/",1), "");
  assert.equal(catalog[0].command, "/m");
  assert.equal(catalog[1].command, "/cwd");
  assert.equal(first("/ro").command,"/rollback");
  assert.match(first("/ro").disabledReason,/Gateway/);
  assert.match(first("/group").title,/2/);
  assert.ok(first("/cw").argPlaceholder);
  assert.equal(first("/fast").command, "/fast");
  assert.equal(first("/th").command, "/theme");
  assert.match(first("/th").argPlaceholder, /light-neutral \| light-warm \| dark-neutral \| dark-warm \| system/);
});

test("Exact aliases, bare slash, compact and paths never become the first suggestion on Enter", () => {
  for (const text of ["/","/new","/memory","/roundtable","/m","/compact","/cwd","/dir","/plan","/fast","/theme"]) {
    assert.equal(completeOnEnter(text,first(text),false),false,text);
    assert.equal(completeOnEnter(text,first(text),true),true,text);
  }
  assert.equal(completeOnEnter("/cw",first("/cw"),false),true);
  assert.equal(completeOnEnter("/th",first("/th"),false),true);
  assert.equal(first("/usr"),undefined);
});

test("/theme shows five presets with exactly one active across all preferences", () => {
  assert.equal(extractThemeSubQuery("/theme", 6), null);
  assert.equal(extractThemeSubQuery("/theme ", 7), "");
  assert.equal(extractThemeSubQuery("/theme W", 8), "w");
  assert.equal(extractThemeSubQuery("/theme warm extra", 17), null);
  assert.equal(extractThemeSubQuery("/cwd ", 5), null);

  const modes = ["light-neutral", "light-warm", "dark-neutral", "dark-warm", "system"];
  for (const theme of ["system", "light", "dark"]) {
    for (const surfaceStyle of ["neutral", "warm"]) {
      for (const typographyMode of ["sans", "editorial"]) {
        const options = buildThemeOptionsCatalog({ theme, surfaceStyle, typographyMode });
        assert.deepEqual(options.map(o => o.command), modes.map(mode => `/theme ${mode}`));
        const active = theme === "system" ? theme : `${theme}-${surfaceStyle}`;
        for (const query of ["", "w", "dark", "light-w", "auto"]) {
          const ranked = rankThemeOptions(options, query);
          assert.equal(ranked.length, 5);
          assert.deepEqual(ranked.filter(o => o.active).map(o => o.command), [`/theme ${active}`]);
        }
      }
    }
  }
  const options = buildThemeOptionsCatalog();
  assert.equal(options.at(-1).active, true);
  assert.equal(rankThemeOptions(options, "w")[0].command, "/theme light-warm");
  assert.equal(completeOnEnter("/theme ", options[0], false), true);
  assert.equal(completeOnEnter("/theme w", options[1], false), true);
  assert.equal(completeOnEnter("/theme dark", options[2], false), false);
  assert.equal(completeOnEnter("/theme dark", options[3], true), true);
});

test("Enabled skills appear in the skill group after built-in commands without displacing built-ins", () => {
  const withSkills = buildSlashCatalog({
    isGateway: true,
    botCount: 2,
    isCanonicalBotChat: false,
    skills: [
      { name: "ego-browser", description: "Control browser", category: "browser" },
      { name: "roadmap-helper", description: "Plan roadmap", category: "pm" },
      { name: "dir-helper", description: "Directory skill", category: "tools" },
      { name: "disabled-skill", description: "Should stay hidden", enabled: false },
      { name: "plan", description: "Must not shadow built-in /plan" },
    ],
  });
  const skillRows = withSkills.filter(item => item.group === "skill");
  assert.deepEqual(skillRows.map(s => s.command), ["/ego-browser", "/roadmap-helper", "/dir-helper"]);
  assert.equal(filterSlashCatalog(withSkills, "ro")[0].command, "/rollback");
  assert.equal(filterSlashCatalog(withSkills, "dir")[0].command, "/cwd");
  assert.equal(filterSlashCatalog(withSkills, "pl")[0].command, "/plan");

  const ego = filterSlashCatalog(withSkills, "ego")[0];
  assert.equal(ego.command, "/ego-browser");
  assert.equal(ego.completeOnly, true);
  assert.equal(completeOnEnter("/ego", ego, false), true);
  assert.equal(completeOnEnter("/ego-browser", ego, false), false);
  assert.equal(completeOnEnter("/ego-browser", ego, true), true);
});
