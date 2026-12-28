localStorage.dermes_ui_prefs_v1 = JSON.stringify({language: 'en'});
window.gateway = true;
window.hold = true;
roster.splice(1, 2,
  {id:'coder', name:'Developer', description:'Builds and tests the Trailhead cycling app', provider:'openai', model:'gpt-5.4', reasoningEffort:'high'},
  {id:'writer', name:'Editor'}, {id:'design', name:'Designer'}, {id:'research', name:'Researcher'});
const titles = [
  'Offline map downloads', 'Route search on mobile', 'Elevation profiles', 'Trail conditions',
  'Night mode for maps', 'Saved rides', 'GPS accuracy', 'Export a GPX file', 'Cache expiry',
  'Route card layout', 'Color contrast', 'Map tile sizes', 'Search filters', 'Weekly ride stats',
  'Sync across devices', 'Release checklist'
];
for (const bot of roster) {
  sessions[bot.id] = titles.map((title,i) => row('route'+i, title, i%5===2?'cli':'api_server', Date.now()-3600000*(1+i)));
}
Object.assign(health, {latencyMs:4, activeModel:'gpt-5.4'});
const models = [
  ['openai','gpt-5.4','GPT-5.4'], ['openai','gpt-5.4-mini','GPT-5.4 mini'],
  ['openai','gpt-5.3-codex','GPT-5.3 Codex'], ['anthropic','claude-opus-4-6','Claude Opus 4.6'],
  ['anthropic','claude-sonnet-4-6','Claude Sonnet 4.6'], ['google','gemini-3.1-pro-preview','Gemini 3.1 Pro'],
  ['deepseek','deepseek-reasoner','DeepSeek Reasoner']
].map(([provider,id,label]) => ({provider,id,label,supportsReasoning:true,reasoningEfforts:['low','medium','high','xhigh']}));
const skills = [
  ['code-review','Check changes for regressions and performance issues.'],
  ['frontend-design','Build responsive pages from the design system.'],
  ['github','Find issues, pull requests and release notes.'],
  ['map-preview','Compare map layers along a sample route.'],
  ['playwright','Test key user flows in the browser.'],
  ['release-notes','Draft a changelog from merged pull requests.']
].map(([name,description],i) => ({name,description,category:'development',enabled:i!==3,
    sourceKind:['custom','hub','bundled'][i%3],revision:'1',tags:[],relativePath:'development/'+name+'/SKILL.md'}));
const routines = [
  ['Morning build report','0 9 * * 1-5','List failed tests and the commits that introduced them.'],
  ['Sync route data','0 3 * * *','Refresh the search index with yesterday’s route updates.'],
  ['Check page speed','0 8 * * 1','Compare mobile load times against our performance budget.'],
  ['Draft release notes','30 17 * * 5','Group this week’s changes by feature and draft a changelog.']
].map(([name,schedule,prompt],i) => ({id:String(i), name:'[bot:coder] '+name, schedule, prompt, paused:i===2}));
const checkpoints = [
  ['ab258ffd','Reuse the route index','14:35'], ['95cf1abe','Add offline search tests','14:20'],
  ['7c0eaf62','Load maps on demand','13:42']
].map(([id,message,time]) => ({hash:id.repeat(5),message,timestamp:'2026-11-18T'+time+':00Z'}));
const diff = [
  'diff --git a/src/search.ts b/src/search.ts','index 822825a..15240ee 100644',
  '--- a/src/search.ts','+++ b/src/search.ts','@@ -10,5 +10,7 @@',
  '+const index = buildIndex(routes);','+',
  ' export function search(query: string) {','-  const index = buildIndex(routes);',
  '-  return index.find(query);','+  const term = query.trim();','+  return term ? index.find(term) : [];',' }',' ',
  'diff --git a/tests/search.test.ts b/tests/search.test.ts','--- a/tests/search.test.ts','+++ b/tests/search.test.ts',
  '@@ -4,1 +4,5 @@',' describe("search", () => {','+  it("ignores empty queries", () => {','+    expect(search(" ")).toEqual([]);','+  });','+'
].join('\n');
const invoke = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd,a={}) => {
  switch (cmd) {
    case 'get_bootstrap_state': return {activeProfileId:node,profiles:[{id:node,name:'Local',model:'gpt-5.4',baseUrl:'http://localhost:8642'}]};
    case 'expand_local_context_refs': return {appendedMarkdown:'<context_ref dermes="diff src/App.tsx">\n'+diff+'\nexport function App() { return <RouteList />; }\n</context_ref>',resolvedLabels:['diff','src/App.tsx'],skippedNotices:[]};
    case 'fetch_workspace_catalog': return {runtimeModel:'gpt-5.4',runtimeProvider:'openai',models,skills:[],remoteSessions:[]};
    case 'fetch_skills_workspace': return {botId:a.scope.botId,canToggle:true,canCliInstall:true,canEditFiles:true,canRevealInFinder:true,skills};
    case 'get_bot_soul': return 'You are the developer for Trailhead, a cycling app. Keep changes small and explain the trade-offs.\n\nCompare performance on the same routes and devices. Include test results and any risks in your summary.';
    case 'fetch_agent_memory': return {botId:a.botId,canEdit:true,file:{revision:'v1',exists:true,content:
      '# Trailhead\n\n- Use TypeScript and React with Tailwind CSS.\n- Show distances in kilometers and elevation in meters.\n- Test maps on slow connections and offline.\n\n# Performance targets\n\n- Load the route list in under 1.5 seconds on mobile.\n- Return search results within 300 ms at the 95th percentile.'}};
    case 'fetch_jobs': return routines;
    case 'fetch_context_breakdown': return {counts:[5600,3200,1800,23800,8200],used:42600,measured:true,limit:64000};
    case 'list_session_checkpoints': return {enabled:true,scope:{sessionId:a.sessionId,reviewId:1,revision:1,generation:3,cwd:'/Projects/trailhead'},checkpoints};
    case 'fetch_checkpoint_diff': return {diff,stat:'',truncated:false,permit:471};
    case 'tail_subagent': return {available:true,truncated:false,text:[
      '$ npm run test:search','✓ search/index.test.ts    18 passed','✓ search/filter.test.ts   12 passed','› Running search/offline.test.ts'
    ].join('\n')};
    case 'send_message': {
      const dispatch = a.onEvent.onmessage;
      a.onEvent.onmessage = event => dispatch(event.type==='text_delta' && event.delta==='answer '+a.payload.prompt ?
          {...event,delta:window.answer} : event);
      break;
    }
  }
  return invoke(cmd,a);
};
