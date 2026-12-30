use super::cli::*;
use super::workspace::*;
use super::yaml_edit::*;
use super::*;
use reqwest::Client;
use std::fs;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn update_input(id: &str, name: &str, description: &str, model: Option<&str>, soul: &str) -> UpdateBotInput {
    UpdateBotInput {
        id: id.to_string(),
        name: name.to_string(),
        description: description.to_string(),
        model: model.map(|s| Some(s.to_string())), provider: None, reasoning_effort: None,
        soul: soul.to_string(),
    }
}

/// 临时目录，测试结束整个删掉。分身相关的测试全都在这里造 `~/.hermes`，不碰真实的家目录。
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "dermes-bots-{tag}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn home(&self) -> PathBuf {
        self.0.join("hermes-home")
    }

    fn join(&self, relative: &str) -> PathBuf {
        self.0.join(relative)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write(path: &Path, content: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

fn node(base_url: &str, ssh_tunnel: Option<&str>) -> ProfileConfig {
    ProfileConfig {
        id: "node".to_string(),
        name: "Local Hermes".to_string(),
        base_url: base_url.to_string(),
        api_key: "node-gateway-key".to_string(),
        provider: None, reasoning_effort: None, reasoning_models: vec![], custom_models: vec![],
        bot_keys: Default::default(),
        credential_store: None, keychain_bots: vec![], credential_state: Default::default(),
        model: "hermes-agent".to_string(),
        ssh_tunnel: ssh_tunnel.map(str::to_string),
        transport: None,
    }
}

fn new_bot(id: &str, name: &str, description: &str, model: Option<&str>, soul: &str) -> CreateBotInput {
    CreateBotInput {
        id: id.to_string(),
        name: name.to_string(),
        description: description.to_string(),
        model: model.map(str::to_string), provider: None, reasoning_effort: None,
        soul: soul.to_string(),
    }
}

/// 照真实安装里的 profile.yaml 造的样例：官方桌面端写的头像、分组，以及折成三行的简介
const REAL_PROFILE_YAML: &str = "description: Inceptio 工程：车端只读运行态诊断、Voyager \n  远端既有容器中的源码分析与构建验证；车端写入/部署/启停需另行授权，\n  协调 inceptio-general。\ndescription_auto: false\nui_meta:\n  hermes-bots:\n    shape: orb:25\n    color: hsl(106 68% 58%)\n    imageKind: shape\n    title: 上海居住专员\n    created: 1797750852722\n  hermes-bots-groups:\n    version: 3\n    updatedAt: 1787471290992\n_ui_meta_revisions:\n  hermes-bots: 1\n";

/// 照真实安装里的 config.yaml 造的样例："gateway" 字样在注释和别的键里都出现过
const REAL_CONFIG_YAML: &str = "# gateway: 注释里也出现这个字样\nagent:\n  max_turns: 40\n  # bot_mode_protocol: true 注释掉的不算\nmodel:\n  provider: custom:zhipu-id\n  default: glm-5.3-flash\n  base_url: https://open.bigmodel.cn/api/coding/paas/v4\nplatforms:\n  feishu:\n    enabled: true\n  api_server:\n    # gateway: 下面这行别把它带偏\n    hermes_gateway_note: x\n    host: 127.0.0.1\n";

#[test]
fn default_identity_binding_never_changes_inherited_node_model() {
    let home = TempDir::new("inspector");
    let root = home.home();
    write(&root.join("profile.yaml"), "ui_meta:\n  other: keep # sibling\n");
    write(&root.join("config.yaml"), "model: original\n");
    let mut input = update_input("default", "我的助手", "记录", Some("bound"), "soul");
    input.provider = Some(Some("example".into()));
    input.reasoning_effort = Some(Some("high".into()));
    let custom = write_default_identity(&root, &input).unwrap();
    assert_eq!(custom.model.as_deref(), Some("bound"));
    assert_eq!(custom.name, "我的助手");
    assert_eq!(custom.provider.as_deref(), Some("example"));
    assert_eq!(custom.reasoning_effort.as_deref(), Some("high"));
    input.model = Some(None);
    input.provider = Some(None);
    input.reasoning_effort = Some(None);
    let reset = write_default_identity(&root, &input).unwrap();
    assert_eq!((reset.model, reset.provider, reset.reasoning_effort), (None, None, None));
    assert!(read_text(&root.join("profile.yaml")).unwrap().contains("other: keep # sibling"));
    assert_eq!(read_text(&root.join("config.yaml")).unwrap(), "model: original\n");
}

#[test]
fn validate_bot_id_follows_the_hermes_rule() {
    for good in ["a", "coder", "r2d2_bot", "inceptio-engineering", "u5bb6-u5ead-u751f-u6d3b-u5065-u5eb7-u4e13-u5458"] {
        assert_eq!(validate_bot_id(good).as_deref(), Ok(good), "{good}");
    }
    // 官方允许的 64 个字符刚好通过，首尾空白被去掉
    let longest = "a".repeat(MAX_BOT_ID_LEN);
    assert_eq!(validate_bot_id(&format!("  {longest}\n")).as_deref(), Ok(longest.as_str()));

    let rejected = [
        ("", "长度"),
        ("   ", "长度"),
        ("Coder", "小写字母或数字开头"),
        ("2B", "只能包含"),
        ("-lead", "小写字母或数字开头"),
        ("_lead", "小写字母或数字开头"),
        ("a.b", "只能包含"),
        ("a/b", "只能包含"),
        ("a/../x", "只能包含"),
        ("a b", "只能包含"),
        ("a;b", "只能包含"),
        ("a$(id)", "只能包含"),
        ("a`id`", "只能包含"),
        ("分身", "小写字母或数字开头"),
    ];
    for (bad, fragment) in rejected {
        let err = validate_bot_id(bad).unwrap_err();
        assert!(err.contains(fragment), "{bad:?}: {err}");
    }
    // 65 个字符超出官方上限
    let err = validate_bot_id(&"a".repeat(MAX_BOT_ID_LEN + 1)).unwrap_err();
    assert!(err.contains("长度"), "{err}");
}

#[test]
fn new_bot_ids_reject_reserved_names() {
    let err = validate_new_bot_id(" default ").unwrap_err();
    assert!(err.contains("内置主分身"), "{err}");
    // hermes 是 default 在 /p/hermes/ 下的别名，占了它 @hermes 会改道
    for reserved in RESERVED_BOT_IDS.iter().filter(|id| **id != "default") {
        let err = validate_new_bot_id(reserved).unwrap_err();
        assert!(err.contains("保留名"), "{reserved}: {err}");
    }
    assert_eq!(validate_new_bot_id(" coder ").as_deref(), Ok("coder"));
}

#[test]
fn hermes_home_follows_hermes_home_env() {
    let fallback = Some(PathBuf::from("/Users/me"));
    assert_eq!(hermes_home_from(Some("/tmp/hh"), fallback.clone()), PathBuf::from("/tmp/hh"));
    // 设了但全是空白，等于没设
    assert_eq!(hermes_home_from(Some("  "), fallback), PathBuf::from("/Users/me/.hermes"));
    assert_eq!(hermes_home_from(None, None), PathBuf::from("./.hermes"));
}

#[test]
fn direct_local_profile_is_loopback_without_a_tunnel() {
    assert!(is_direct_local_profile(&node("http://127.0.0.1:8642", None)));
    assert!(is_direct_local_profile(&node("http://localhost:8642", None)));
    assert!(is_direct_local_profile(&node("http://[::1]:8642", None)));
    assert!(is_direct_local_profile(&node("http://127.0.0.1:8642/p/coder", Some("   "))));
    // 空白隧道等于没有隧道；配了隧道、或者主机不是回环地址，都算远端
    assert!(!is_direct_local_profile(&node("http://127.0.0.1:18642", Some("ssh -N -L 18642:127.0.0.1:8642 u@h"))));
    assert!(!is_direct_local_profile(&node("https://hermes.example.com", None)));
    assert!(!is_direct_local_profile(&node("不是地址", None)));
}

#[test]
fn bot_dir_refuses_ids_that_could_escape_the_profiles_dir() {
    let home = Path::new("/Users/me/.hermes");
    assert_eq!(bot_dir_in(home, "default").unwrap(), PathBuf::from("/Users/me/.hermes"));
    assert_eq!(bot_dir_in(home, " coder ").unwrap(), PathBuf::from("/Users/me/.hermes/profiles/coder"));
    for bad in ["../.ssh", "..", "/etc", "a/../../b"] {
        assert!(bot_dir_in(home, bad).is_err(), "{bad}");
    }
}

#[test]
fn yaml_scalar_reads_nested_wrapped_and_quoted_values() {
    // 嵌套的官方标题、折成三行的简介
    assert_eq!(yaml_scalar(REAL_PROFILE_YAML, &["ui_meta", "hermes-bots", "title"]).as_deref(), Some("上海居住专员"));
    assert_eq!(
        yaml_scalar(REAL_PROFILE_YAML, &["description"]).as_deref(),
        Some("Inceptio 工程：车端只读运行态诊断、Voyager 远端既有容器中的源码分析与构建验证；车端写入/部署/启停需另行授权， 协调 inceptio-general。")
    );
    // 同名但更深一层的 hermes-bots 不是 ui_meta 的下一级
    assert_eq!(yaml_scalar(REAL_PROFILE_YAML, &["hermes-bots"]), None);
    assert_eq!(yaml_scalar(REAL_PROFILE_YAML, &["ui_meta", "hermes-bots", "groups"]), None);
    // title 在更深一层（hermes-bots 下面），不是 ui_meta 的直接子键
    assert_eq!(yaml_scalar(REAL_PROFILE_YAML, &["ui_meta", "title"]), None);
    assert_eq!(yaml_scalar(REAL_PROFILE_YAML, &["description_auto"]).as_deref(), Some("false"));

    // 模型在 model 段下面；顶层的 model: 本身没有值
    assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["model"]).as_deref(), None);
    assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["model", "default"]).as_deref(), Some("glm-5.3-flash"));
    assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["model", "base_url"]).as_deref(), Some("https://open.bigmodel.cn/api/coding/paas/v4"));
    assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["agent", "max_turns"]).as_deref(), Some("40"));
    // 注释里的、以及更深一层的同名键都不算顶层键
    assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["gateway"]), None);
    assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["agent", "bot_mode_protocol"]), None);
    assert_eq!(yaml_scalar(REAL_CONFIG_YAML, &["api_server"]), None);

    let quoted = "a: \"x # 不是注释\"\nb: 'it''s'\nc: null\nd: ~\ne:\nf: bare value # 行内注释\ng: \"\"\nh: |\n  第一行\n  第二行\ni: after\n";
    assert_eq!(yaml_scalar(quoted, &["a"]).as_deref(), Some("x # 不是注释"));
    assert_eq!(yaml_scalar(quoted, &["b"]).as_deref(), Some("it's"));
    for empty in ["c", "d", "e", "g", "h"] {
        assert_eq!(yaml_scalar(quoted, &[empty]), None, "{empty}");
    }
    assert_eq!(yaml_scalar(quoted, &["f"]).as_deref(), Some("bare value"));
    assert_eq!(yaml_scalar(quoted, &["i"]).as_deref(), Some("after"));
    assert_eq!(yaml_scalar("", &["x"]), None);
}

#[test]
fn upsert_replaces_a_value_in_place_and_leaves_every_other_line_alone() {
    let updated = upsert_yaml_scalar(REAL_PROFILE_YAML, &["description"], "新的 \"简介\"");
    let expected = REAL_PROFILE_YAML.replacen(
        "description: Inceptio 工程：车端只读运行态诊断、Voyager \n  远端既有容器中的源码分析与构建验证；车端写入/部署/启停需另行授权，\n  协调 inceptio-general。\n",
        "description: \"新的 \\\"简介\\\"\"\n",
        1,
    );
    // 折行的旧简介整段换成一行，头像、分组、修订号一个字符都没动
    assert_eq!(updated, expected);
    assert_eq!(yaml_scalar(&updated, &["ui_meta", "hermes-bots", "shape"]).as_deref(), Some("orb:25"));

    let updated = upsert_yaml_scalar(&updated, &["ui_meta", "hermes-bots", "title"], "家庭生活健康专员");
    assert_eq!(yaml_scalar(&updated, &["ui_meta", "hermes-bots", "title"]).as_deref(), Some("家庭生活健康专员"));
    assert!(updated.contains("    imageKind: shape\n    title: \"家庭生活健康专员\"\n    created: 1797750852722\n"));

    // 模型：只换 model 段里的 default 一行
    let updated = upsert_yaml_scalar(REAL_CONFIG_YAML, &["model", "default"], "gpt-6.3-astra");
    assert_eq!(updated, REAL_CONFIG_YAML.replacen("  default: glm-5.3-flash\n", "  default: \"gpt-6.3-astra\"\n", 1));

    // 反复写同一个值结果不再变化
    assert_eq!(upsert_yaml_scalar(&updated, &["model", "default"], "gpt-6.3-astra"), updated);

    // 块标量整体被替换，原来缩进的正文不会留下来变成孤儿行
    let block = "note: |\n  第一行\n\n  第三行\nnext: 1\n";
    assert_eq!(upsert_yaml_scalar(block, &["note"], "x"), "note: \"x\"\nnext: 1\n");
}

#[test]
fn upsert_adds_missing_keys_where_they_belong() {
    // 顶层缺 gateway 段：接在文件末尾，原有内容逐字不变
    let updated = upsert_yaml_scalar(REAL_CONFIG_YAML, &["gateway", "multiplex_profiles"], "true");
    assert_eq!(updated, format!("{REAL_CONFIG_YAML}gateway:\n  multiplex_profiles: \"true\"\n"));

    // 已有 gateway 段：插进这一段里，缩进跟着它原来的子键走，下一段顶上的注释留在原位
    let config = "model:\n    default: a\n\n# platforms 的说明\nplatforms:\n    enabled: true\ngateway:\n    host: 127.0.0.1\n    # port: 8642\n\n# agent 的说明\nagent:\n    max_turns: 3\n";
    let updated = upsert_yaml_scalar(config, &["gateway", "multiplex_profiles"], "true");
    assert_eq!(
        updated,
        "model:\n    default: a\n\n# platforms 的说明\nplatforms:\n    enabled: true\ngateway:\n    host: 127.0.0.1\n    # port: 8642\n    multiplex_profiles: \"true\"\n\n# agent 的说明\nagent:\n    max_turns: 3\n"
    );
    // 空的段、没有结尾换行的文件
    assert_eq!(upsert_yaml_scalar("gateway:\nagent:\n  a: 1", &["gateway", "multiplex_profiles"], "true"), "gateway:\n  multiplex_profiles: \"true\"\nagent:\n  a: 1\n");

    // 中间层也缺：逐层补出来，挂在 profile.yaml 末尾
    let updated = upsert_yaml_scalar("description: \"x\"\n", &["ui_meta", "hermes-bots", "title"], "Coder");
    assert_eq!(updated, "description: \"x\"\nui_meta:\n  hermes-bots:\n    title: \"Coder\"\n");

    // hermes-bots 已有但还没有 title：补在它这一段的末尾，不串到旁边的 hermes-bots-groups 里
    let profile = "ui_meta:\n  hermes-bots:\n    groups: []\n    group: null\n  hermes-bots-groups:\n    version: 3\n";
    let updated = upsert_yaml_scalar(profile, &["ui_meta", "hermes-bots", "title"], "General");
    assert_eq!(updated, "ui_meta:\n  hermes-bots:\n    groups: []\n    group: null\n    title: \"General\"\n  hermes-bots-groups:\n    version: 3\n");

    // 空的行内对象展开成块写法
    let updated = upsert_yaml_scalar("ui_meta: {}\n", &["ui_meta", "hermes-bots", "title"], "Coder");
    assert_eq!(updated, "ui_meta:\n  hermes-bots:\n    title: \"Coder\"\n");

    // 空文件、带换行的空文件
    assert_eq!(upsert_yaml_scalar("", &["a"], "1"), "a: \"1\"\n");
    assert_eq!(upsert_yaml_scalar("\n", &["a"], "1"), "\na: \"1\"\n");
}

#[test]
fn upsert_declines_layouts_it_cannot_edit_safely() {
    // 中间层已经是一个值，往里塞键会改坏文件：原样返回
    let flow = "ui_meta: {hermes-bots: {title: old}}\nother: 1\n";
    assert_eq!(upsert_yaml_scalar(flow, &["ui_meta", "hermes-bots", "title"], "new"), flow);
    let scalar = "ui_meta: 不是映射\nother: 1\n";
    assert_eq!(upsert_yaml_scalar(scalar, &["ui_meta", "hermes-bots"], "new"), scalar);
}

#[test]
fn enable_multiplex_edits_only_the_gateway_section() {
    let dir = TempDir::new("multiplex");
    let home = dir.home();

    // 配置里写的是旧版的 false（新版已把它当成没设）：一样要补上明确的 true
    write(
        &home.join("config.yaml"),
        &format!("{REAL_CONFIG_YAML}gateway:\n  host: 127.0.0.1\n  multiplex_profiles: false\nagent_bot: 1\n"),
    );
    assert!(!check_local_multiplex_in(&home));
    assert_eq!(enable_local_multiplex_in(&home).unwrap(), true);
    let after = fs::read_to_string(home.join("config.yaml")).unwrap();
    assert!(after.contains("gateway:\n  host: 127.0.0.1\n  multiplex_profiles: true\nagent_bot: 1\n"), "{after}");
    // 写进去的是布尔的 true，不是字符串 "true"
    assert!(after.lines().any(|line| line == "  multiplex_profiles: true"), "{after}");
    assert!(!after.contains("\"true\""), "{after}");
    // 前面那些带 "gateway" 字样的注释和别的键都没被动过
    assert!(after.starts_with(REAL_CONFIG_YAML));
    // bot_mode_protocol 没明确关过，就不往 agent 段里写
    assert_eq!(yaml_scalar(&after, &["agent", "bot_mode_protocol"]), None);
    assert!(check_local_multiplex_in(&home));
    // 已经是 true：不改文件
    assert_eq!(enable_local_multiplex_in(&home).unwrap(), false);
    assert_eq!(fs::read_to_string(home.join("config.yaml")).unwrap(), after);

    // 明确关过 bot_mode_protocol：改回 true，agent 段其余的键不动
    write(
        &home.join("config.yaml"),
        "agent:\n  max_turns: 40\n  bot_mode_protocol: false\n",
    );
    assert_eq!(enable_local_multiplex_in(&home).unwrap(), true);
    let after = fs::read_to_string(home.join("config.yaml")).unwrap();
    assert_eq!(after, "agent:\n  max_turns: 40\n  bot_mode_protocol: true\ngateway:\n  multiplex_profiles: true\n");
    // 以前写成带引号字符串的也按开着算，不会再动文件
    write(&home.join("config.yaml"), "gateway:\n  multiplex_profiles: \"true\"\n");
    assert!(check_local_multiplex_in(&home));
    assert_eq!(enable_local_multiplex_in(&home).unwrap(), false);

    // 顶层的同名别名也算开启过
    write(&home.join("config.yaml"), "multiplex_profiles: yes\n");
    assert!(check_local_multiplex_in(&home));
    // 写着 false 不算
    write(&home.join("config.yaml"), "multiplex_profiles: false\n");
    assert!(!check_local_multiplex_in(&home));
    // 没有 config.yaml
    assert!(!check_local_multiplex_in(&dir.join("nowhere")));
}

#[cfg(unix)]
#[test]
fn rewriting_config_keeps_it_private() {
    use std::os::unix::fs::PermissionsExt;
    let dir = TempDir::new("multiplex-mode");
    let home = dir.home();
    write(&home.join("config.yaml"), "agent:\n  a: 1\n");
    fs::set_permissions(home.join("config.yaml"), fs::Permissions::from_mode(0o644)).unwrap();
    enable_local_multiplex_in(&home).unwrap();
    let mode = |path: PathBuf| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    // 原来是 0644 的还是 0644
    assert_eq!(mode(home.join("config.yaml")), 0o644);
    // 同目录下不留临时文件
    let names: Vec<String> = fs::read_dir(&home).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().to_string()).collect();
    assert_eq!(names, vec!["config.yaml".to_string()]);
}

#[test]
fn scan_lists_default_first_then_named_profiles() {
    let dir = TempDir::new("scan");
    let home = dir.home();
    write(&home.join("config.yaml"), REAL_CONFIG_YAML);
    write(&home.join("SOUL.md"), "# Hermes\n你是统筹。\n");
    write(&home.join(".env"), "API_SERVER_KEY=root-key\nOPENROUTER_API_KEY=or-key\n");

    let profiles = home.join("profiles");
    write(&profiles.join("coder/profile.yaml"), REAL_PROFILE_YAML);
    write(&profiles.join("coder/config.yaml"), REAL_CONFIG_YAML);
    write(&profiles.join("coder/SOUL.md"), "# coder\n\n负责并发安全审计。\n");
    // 没写简介：拿 SOUL.md 的第一行正文顶上；没有 profile.yaml 就用代号当名字
    write(&profiles.join("reviewer/SOUL.md"), "# Reviewer\n\n```\n不是正文\n```\n负责挑刺与反例。\n");
    // 既有通用显示名、又有官方 Bot Mode 标题：花名册里显示后者
    write(&profiles.join("writer/profile.yaml"), "display_name: 写手\nui_meta:\n  hermes-bots:\n    title: 首席写手\n");
    // 官方把中文名编码成 uXXXX，长度超过 30：照样要认
    write(&profiles.join("u4e0a-u6d77/profile.yaml"), "ui_meta:\n  hermes-bots:\n    title: \"上海居住\"\n");
    // 这些都不是在用的分身：留了墓碑的、没带身份文件的、代号不合法的
    write(&profiles.join("ghost/config.yaml"), "model:\n  default: x\n");
    write(&profiles.join(".deleted/ghost"), "deleted\n");
    write(&profiles.join("logs-cache/keep"), "");
    write(&profiles.join("Bad-Name/config.yaml"), "");

    let bots = scan_local_bots_in(&home, "fallback-model");

    let ids: Vec<&str> = bots.iter().map(|bot| bot.id.as_str()).collect();
    assert_eq!(ids, ["default", "coder", "reviewer", "u4e0a-u6d77", "writer"]);
    let by_id = |id: &str| bots.iter().find(|bot| bot.id == id).unwrap();

    let default = by_id("default");
    assert!(default.is_default);
    assert_eq!((default.name.as_str(), default.description.as_str()), ("Hermes", "默认主控 Agent"));
    assert_eq!(default.model.as_deref(), Some("glm-5.3-flash"));
    assert!(default.has_soul);

    let coder = by_id("coder");
    assert_eq!(coder.name, "上海居住专员");
    assert!(coder.description.starts_with("Inceptio 工程：") && coder.description.ends_with("协调 inceptio-general。"), "{}", coder.description);
    assert_eq!(coder.model.as_deref(), Some("glm-5.3-flash"));
    assert!(coder.has_soul && !coder.is_default);

    let reviewer = by_id("reviewer");
    assert_eq!((reviewer.name.as_str(), reviewer.description.as_str()), ("reviewer", "负责挑刺与反例。"));
    assert_eq!(reviewer.model, None);

    assert_eq!(by_id("u4e0a-u6d77").name, "上海居住");
    assert_eq!(by_id("writer").name, "首席写手");
    assert!(!by_id("u4e0a-u6d77").has_soul);

    // 没有 default 的模型配置时退回节点自己的模型；连 SOUL.md 都没有就没有人格
    let bare = TempDir::new("scan-bare");
    write(&bare.home().join("profiles/notes/.env"), "X=1\n");
    let bots = scan_local_bots_in(&bare.home(), "fallback-model");
    assert_eq!(bots.len(), 2);
    assert_eq!(bots[0].model.as_deref(), Some("fallback-model"));
    assert!(!bots[0].has_soul);
    assert_eq!(bots[1].id, "notes");
}

#[test]
fn scoped_profile_uses_only_explicit_keys() {
    let mut local = node("http://127.0.0.1:8642", None);
    local.bot_keys.insert("biz".into(), "explicit".into());
    assert_eq!(scoped_profile_for_bot(&local, Some("biz")).unwrap().api_key, "explicit");
    assert_eq!(scoped_profile_for_bot(&local, Some("other")).unwrap().api_key, "node-gateway-key");
    assert!(scoped_profile_for_bot(&local, Some("../biz")).is_err());
}

#[test]
fn ac_c08_clear_binding_preserves_neighbors_comments_and_legacy_edits() {
    let dir = TempDir::new("binding");
    let home = dir.home();
    let bot = home.join("profiles/coder");
    let cfg = bot.join("config.yaml");
    let profile = bot.join("profile.yaml");
    write(&profile, "model: old # profile note\nprovider: legacy\nreasoning_effort: low\nother: keep\n");
    write(&cfg, "model: # model notes\n  default: old # inline\n  provider: old\n  reasoning_effort: low\n  base_url: keep\n  # keep\nagent:\n  reasoning_effort: high\n");
    let save = |fields: serde_json::Value| {
        let mut payload = serde_json::json!({"id":"coder", "name":"Coder","description":"desc","soul":"body"});
        payload.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        write_bot_files_in(&home, &serde_json::from_value(payload).unwrap()).unwrap()
    };
    let bound = save(serde_json::json!({"model":"same","provider":"b","reasoningEffort":"medium"}));
    assert_eq!(bound.provider.as_deref(), Some("b"));
    assert_eq!(bound.reasoning_effort.as_deref(), Some("medium"));
    assert_eq!(save(serde_json::json!({})), bound);
    assert_eq!(save(serde_json::json!({"model":null})), bound);
    assert_eq!(save(serde_json::json!({"model":""})), bound);
    let cleared = save(serde_json::json!({"model":null,"provider":null,"reasoningEffort":null}));
    assert_eq!(scan_local_bots_in(&home, "base")[1], cleared);
    assert_eq!((cleared.model, cleared.provider, cleared.reasoning_effort), (None,None,None));
    assert_eq!(fs::read_to_string(cfg).unwrap(),
        "model: # model notes\n  # inline\n  base_url: keep\n  # keep\nagent:\n  reasoning_effort: high\n");
    assert!(fs::read_to_string(profile).unwrap().starts_with("# profile note\nother: keep\n"));
    let folded = "model:\n  default: >-\n    long\n    old\n  timeout: 1\n";
    assert_eq!(remove_yaml_leaf(folded, &["model","default"]), "model:\n  timeout: 1\n");
}

#[test]
fn clear_nested_profile_preserves_siblings_and_refuses_opaque_maps() {
    let dir = TempDir::new("nested-binding");
    let home = dir.home();
    let bot = home.join("profiles/coder");
    let cfg = bot.join("config.yaml");
    let profile = bot.join("profile.yaml");
    let clear = serde_json::from_value(serde_json::json!({
        "id":"coder","name":"Coder","description":"desc","soul":"body",
        "model":null,"provider":null,"reasoningEffort":null
    })).unwrap();
    write(&profile, "model: # defaults\n  'default': old\n  provider: b\n  timeout: 25\n");
    write(&cfg, "model: {default: a, timeout: 5}\n");
    assert!(write_bot_files_in(&home, &clear).is_err());
    assert_eq!(fs::read_to_string(&cfg).unwrap(), "model: {default: a, timeout: 5}\n");
    assert!(!bot.join("SOUL.md").exists());
    write(&cfg, "model: {}\n");
    let bot = write_bot_files_in(&home, &clear).unwrap();
    assert_eq!((bot.model, bot.provider, bot.reasoning_effort), (None, None, None));
    assert!(fs::read_to_string(profile).unwrap().starts_with("model: # defaults\n  timeout: 25\n"));
}

#[test]
fn writing_a_bot_preserves_official_metadata_and_sets_model() {
    let dir = TempDir::new("write");
    let home = dir.home();
    let bot = home.join("profiles/coder");
    write(&bot.join("profile.yaml"), REAL_PROFILE_YAML);
    write(&bot.join("config.yaml"), REAL_CONFIG_YAML);

    let summary = write_bot_files_in(
        &home,
        &update_input("coder", " Rust 架构师 ", " 负责并发安全审计 ", Some(" gpt-6.3-astra "), ""),
    )
    .unwrap();

    let profile_yaml = fs::read_to_string(bot.join("profile.yaml")).unwrap();
    assert_eq!(
        profile_yaml,
        REAL_PROFILE_YAML
            .replacen("description: Inceptio 工程：车端只读运行态诊断、Voyager \n  远端既有容器中的源码分析与构建验证；车端写入/部署/启停需另行授权，\n  协调 inceptio-general。\n", "description: \"负责并发安全审计\"\n", 1)
            .replacen("    title: 上海居住专员\n", "    title: \"Rust 架构师\"\n", 1)
            .replacen("description_auto: false\n", "description_auto: \"false\"\n", 1)
            + "display_name: \"Rust 架构师\"\n"
    );
    // 头像形状、颜色、创建时间、分组版本号都还在
    for kept in ["shape: orb:25", "color: hsl(106 68% 58%)", "created: 1797750852722", "version: 3"] {
        assert!(profile_yaml.contains(kept), "{kept}");
    }
    // config.yaml 只多了 model.default 这一处改动
    let config_yaml = fs::read_to_string(bot.join("config.yaml")).unwrap();
    assert_eq!(config_yaml, REAL_CONFIG_YAML.replacen("  default: glm-5.3-flash\n", "  default: \"gpt-6.3-astra\"\n", 1));
    // 没给人格：按代号、名字、简介生成模板
    let soul = fs::read_to_string(bot.join("SOUL.md")).unwrap();
    assert!(soul.starts_with("# Rust 架构师 (@coder)\n\n你是团队中的专家分身 **Rust 架构师**。\n职责定位：负责并发安全审计\n"), "{soul}");

    assert_eq!(
        serde_json::to_value(&summary).unwrap(),
        serde_json::json!({
            "id": "coder", "name": "Rust 架构师", "description": "负责并发安全审计",
            "model": "gpt-6.3-astra", "provider": "custom:zhipu-id", "isDefault": false, "hasSoul": true, "busy": false,
        })
    );
    // 扫描读回来的就是刚写进去的
    let scanned = scan_local_bots_in(&home, "fallback").remove(1);
    assert_eq!(scanned, summary);

    // 再改一次：不带模型时不动 config.yaml；给了人格就原样写入
    fs::remove_file(bot.join("profile.yaml")).unwrap();
    write(&bot.join("profile.yaml"), "description: \"旧简介\"\ndescription_auto: true\n");
    let summary = write_bot_files_in(&home, &update_input("coder", "", "新简介", None, "# 我的人格\n")).unwrap();
    assert_eq!(fs::read_to_string(bot.join("config.yaml")).unwrap(), config_yaml);
    assert_eq!(summary.model.as_deref(), Some("gpt-6.3-astra"));
    // 没给名字就用代号
    assert_eq!(summary.name, "coder");
    let profile_yaml = fs::read_to_string(bot.join("profile.yaml")).unwrap();
    assert_eq!(profile_yaml, "description: \"新简介\"\ndescription_auto: \"false\"\ndisplay_name: \"coder\"\nui_meta:\n  hermes-bots:\n    title: \"coder\"\n");
    assert_eq!(fs::read_to_string(bot.join("SOUL.md")).unwrap(), "# 我的人格\n");

    // default 只改 SOUL.md：名字、简介、模型都不写进它的配置
    write(&home.join("config.yaml"), REAL_CONFIG_YAML);
    write(&home.join("profile.yaml"), "display_name: General\n");
    let summary = write_bot_files_in(&home, &update_input("default", "改名", "简介", Some("别的模型"), "# 主分身人格\n")).unwrap();
    assert_eq!(fs::read_to_string(home.join("SOUL.md")).unwrap(), "# 主分身人格\n");
    assert_eq!(fs::read_to_string(home.join("profile.yaml")).unwrap(), "display_name: General\n");
    assert_eq!(fs::read_to_string(home.join("config.yaml")).unwrap(), REAL_CONFIG_YAML);
    assert_eq!((summary.name.as_str(), summary.model.as_deref()), ("Hermes", Some("glm-5.3-flash")));
    assert!(summary.is_default && summary.has_soul);
    // 不许把主分身的人格清空
    let err = write_bot_files_in(&home, &update_input("default", "Hermes", "", None, "  ")).unwrap_err();
    assert!(err.contains("不能清空"), "{err}");

    // 不存在的分身、不合法的代号
    let err = write_bot_files_in(&home, &update_input("ghost", "", "", None, "x")).unwrap_err();
    assert!(err.contains("@ghost 不存在"), "{err}");
    assert!(write_bot_files_in(&home, &update_input("../x", "", "", None, "x")).is_err());
}

#[tokio::test]
async fn create_without_the_cli_builds_a_working_profile_by_hand() {
    let dir = TempDir::new("create-manual");
    let home = dir.home();
    write(&home.join(".env"), "OPENROUTER_API_KEY=or-key\n");
    write(&home.join("config.yaml"), REAL_CONFIG_YAML);

    let created = create_local_bot_in(&home, None, new_bot(" coder ", "Rust 架构师", "负责并发安全审计", Some("gpt-6.3-astra"), ""))
        .await
        .unwrap();
    assert_eq!(created.id, "coder");
    assert_eq!(created.model.as_deref(), Some("gpt-6.3-astra"));

    let bot = home.join("profiles/coder");
    assert!(!bot.join(".env").exists());
    assert_eq!(fs::read_to_string(bot.join("config.yaml")).unwrap(), "model:\n  default: \"gpt-6.3-astra\"\n");
    assert_eq!(yaml_scalar(&fs::read_to_string(bot.join("profile.yaml")).unwrap(), &["ui_meta", "hermes-bots", "title"]).as_deref(), Some("Rust 架构师"));
    assert!(bot.join("SOUL.md").is_file());

    // 同目录下不留临时文件
    let mut names: Vec<String> = fs::read_dir(&bot).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().to_string()).collect();
    names.sort();
    assert_eq!(names, ["SOUL.md", "config.yaml", "profile.yaml"]);

    // 已存在、保留名都不许再建，家目录里不多出任何东西
    let err = create_local_bot_in(&home, None, new_bot("coder", "", "", None, "")).await.unwrap_err();
    assert!(err.contains("@coder 已存在"), "{err}");
    let err = create_local_bot_in(&home, None, new_bot("hermes", "", "", None, "")).await.unwrap_err();
    assert!(err.contains("保留名"), "{err}");
    let err = create_local_bot_in(&home, None, new_bot("../evil", "", "", None, "")).await.unwrap_err();
    assert!(err.starts_with("分身代号"), "{err}");
    let mut names: Vec<String> = fs::read_dir(home.join("profiles")).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().to_string()).collect();
    names.sort();
    assert_eq!(names, ["coder"]);

}

/// 一个假的 hermes 命令：记下收到的参数和 HERMES_HOME，按官方 CLI 的大致样子建出目录。
/// 同目录下放了 `refuse` 文件就模拟 CLI 拒绝执行。
fn fake_cli(dir: &TempDir) -> PathBuf {
    let script = dir.join("bin/hermes");
    write(
        &script,
        "#!/bin/sh\nhere=$(cd \"$(dirname \"$0\")\" && pwd)\necho \"$HERMES_HOME|$*\" >> \"$here/../cli.log\"\nid=\"$3\"\nif [ -f \"$here/../refuse\" ]; then echo \"Error: profile '$id' is busy\" >&2; exit 1; fi\nif [ \"$2\" = create ]; then\n  mkdir -p \"$HERMES_HOME/profiles/$id\"\n  printf 'OPENROUTER_API_KEY=cli-key\\nAPI_SERVER_KEY=made-by-cli\\n' > \"$HERMES_HOME/profiles/$id/.env\"\n  printf 'model:\\n  provider: custom\\n  default: glm-5.3-flash\\n' > \"$HERMES_HOME/profiles/$id/config.yaml\"\n  printf 'description: CLI 写的简介\\n' > \"$HERMES_HOME/profiles/$id/profile.yaml\"\nfi\nexit 0\n",
    );
    let mut perms = fs::metadata(&script).unwrap().permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        perms.set_mode(0o755);
    }
    fs::set_permissions(&script, perms).unwrap();
    script
}

#[tokio::test]
async fn create_uses_the_hermes_cli_when_available() {
    let dir = TempDir::new("create-cli");
    let home = dir.home();
    write(&home.join(".env"), "API_SERVER_KEY=root-key\n");

    let created = create_local_bot_in(&home, Some(&fake_cli(&dir)), new_bot("coder", "Rust 架构师", "负责并发安全审计", Some("gpt-6.3-astra"), "# 我的人格\n"))
        .await
        .unwrap();

    // 走的是官方的克隆创建，HERMES_HOME 指到当前这个家目录，不生成同名命令
    let log = fs::read_to_string(dir.join("cli.log")).unwrap();
    assert_eq!(log, format!("{}|profile create coder --clone-from default --no-alias\n", home.display()));
    let bot = home.join("profiles/coder");
    // CLI 拷过来的密钥原样保留，不被节点的密钥盖掉
    assert_eq!(fs::read_to_string(bot.join(".env")).unwrap(), "OPENROUTER_API_KEY=cli-key\nAPI_SERVER_KEY=made-by-cli\n");
    // config.yaml 里 CLI 写的其他键不动，只有 default 被换成绑定的模型
    assert_eq!(fs::read_to_string(bot.join("config.yaml")).unwrap(), "model:\n  provider: custom\n  default: \"gpt-6.3-astra\"\n");
    assert_eq!(fs::read_to_string(bot.join("SOUL.md")).unwrap(), "# 我的人格\n");
    assert_eq!(created.model.as_deref(), Some("gpt-6.3-astra"));

    // 老版本 CLI 不认 --no-alias：去掉它再试一次
    fs::remove_file(dir.join("cli.log")).unwrap();
    let script = dir.join("bin/old-hermes");
    write(&script, "#!/bin/sh\necho \"$*\" >> \"$(dirname \"$0\")/../cli.log\"\ncase \"$*\" in *--no-alias*) echo \"unrecognized arguments: --no-alias\" >&2; exit 2;; esac\nmkdir -p \"$HERMES_HOME/profiles/$3\"\nexit 0\n");
    let mut perms = fs::metadata(&script).unwrap().permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        perms.set_mode(0o755);
    }
    fs::set_permissions(&script, perms).unwrap();
    create_local_bot_in(&home, Some(&script), new_bot("writer", "写手", "", None, "")).await.unwrap();
    assert_eq!(fs::read_to_string(dir.join("cli.log")).unwrap(), "profile create writer --clone-from default --no-alias\nprofile create writer --clone-from default\n");
    assert!(home.join("profiles/writer/SOUL.md").is_file());

    // 机器上根本没有这个命令：等于要走手工方式
    assert!(run_hermes_cli(Some(Path::new("/nonexistent/hermes")), &home, &["profile", "list"]).await.is_none());
}

#[tokio::test]
async fn create_reports_cli_failure_and_only_removes_new_empty_dirs() {
    let dir = TempDir::new("create-cli-fail");
    let home = dir.home();
    write(&home.join(".env"), "API_SERVER_KEY=root-key\n");
    // 假 CLI 什么都不建，只报错退出
    let script = dir.join("bin/hermes");
    write(&script, "#!/bin/sh\necho \"$*\" >> \"$(dirname \"$0\")/../cli.log\"\necho \"Error: skill seeding crashed\" >&2\nexit 1\n");
    let mut perms = fs::metadata(&script).unwrap().permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        perms.set_mode(0o755);
    }
    fs::set_permissions(&script, perms).unwrap();

    let create = || create_local_bot_in(&home, Some(&script), new_bot("coder", "", "", None, ""));
    assert!(create().await.unwrap_err().contains("skill seeding crashed"));
    let target = home.join("profiles/coder");
    assert!(!target.exists());
    fs::write(&script, "#!/bin/sh\nmkdir -p \"$HERMES_HOME/profiles/$3\"\necho refused >&2\nexit 1\n").unwrap();
    assert!(create().await.unwrap_err().contains("refused"));
    assert!(!target.exists());
    fs::write(&script, "#!/bin/sh\nmkdir -p \"$HERMES_HOME/profiles/$3\"\ntouch \"$HERMES_HOME/profiles/$3/keep\"\nexit 1\n").unwrap();
    assert!(create().await.is_err());
    assert!(target.join("keep").exists());
    fs::remove_file(target.join("keep")).unwrap();
    assert!(create().await.unwrap_err().contains("已存在"));
    assert!(target.exists());
}

#[tokio::test]
async fn delete_goes_through_the_cli_and_keeps_the_dir_when_it_refuses() {
    let dir = TempDir::new("delete");
    let home = dir.home();
    let bot = home.join("profiles/coder");
    write(&bot.join(".env"), "X=1\n");
    let cli = fake_cli(&dir);

    // default 不能删；不合法的代号在碰任何东西之前就被拦下
    let err = delete_local_bot_in(&home, Some(&cli), "default").await.unwrap_err();
    assert!(err.contains("默认主分身不能删除"), "{err}");
    assert!(delete_local_bot_in(&home, Some(&cli), "../coder").await.is_err());
    assert!(!dir.join("cli.log").exists());

    // CLI 拒绝的时候把原因带回去，目录原样留着
    write(&dir.join("refuse"), "");
    let err = delete_local_bot_in(&home, Some(&cli), "coder").await.unwrap_err();
    assert!(err.contains("profile 'coder' is busy"), "{err}");
    assert!(bot.is_dir());

    // 没有 CLI（手工建的分身）：直接删目录。留了墓碑不碍事，目录删掉就不算分身了
    delete_local_bot_in(&home, None, " coder ").await.unwrap();
    assert!(!bot.exists());
    // 本来就不存在也算删掉了
    delete_local_bot_in(&home, None, "ghost").await.unwrap();
}

/// 起一个按路径回固定状态码与正文的本地服务，记录收到的请求行。
async fn spawn_mock<F>(respond: F) -> (String, Arc<StdMutex<Vec<String>>>)
where
    F: Fn(&str) -> (u16, String) + Send + Sync + 'static,
{
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let seen: Arc<StdMutex<Vec<String>>> = Arc::default();
    let server_seen = seen.clone();
    let respond = Arc::new(respond);
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let (seen, respond) = (server_seen.clone(), respond.clone());
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 2048];
                while !buf.windows(4).any(|window| window == b"\r\n\r\n") {
                    match socket.read(&mut chunk).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => buf.extend_from_slice(&chunk[..n]),
                    }
                }
                let head = String::from_utf8_lossy(&buf).to_string();
                let mut words = head.split_whitespace();
                let line = match (words.next(), words.next()) {
                    (Some(method), Some(path)) => format!("{method} {path}"),
                    _ => String::new(),
                };
                seen.lock().unwrap().push(line.clone());
                let (status, body) = respond(&line);
                let response = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                let _ = socket.write_all(response.as_bytes()).await;
            });
        }
    });
    (base_url, seen)
}

fn requests(seen: &Arc<StdMutex<Vec<String>>>) -> Vec<String> {
    seen.lock().unwrap().clone()
}

#[tokio::test]
async fn gateway_listing_is_used_when_the_node_offers_it() {
    let (base_url, seen) = spawn_mock(|line| match line {
        line if line.starts_with("GET /api/profiles") => (200, "{\"profiles\":[{\"name\":\"default\",\"display_name\":\"General\"},{\"name\":\"coder\",\"bot_title\":\"写手\",\"description\":\"负责写\",\"model\":{\"default\":\"glm-5.3-flash\"},\"active\":true},{\"name\":\"Bad Name\"}]}".to_string()),
        _ => (404, "{}".to_string()),
    })
    .await;
    let profile = node(&base_url, None);

    let bots = fetch_gateway_bots(&Client::new(), &profile).await.unwrap();
    assert_eq!(
        serde_json::to_value(&bots).unwrap(),
        serde_json::json!([
            {"id":"default","name":"General","description":"","model":null,"isDefault":true,"hasSoul":true,"busy":false},
            {"id":"coder","name":"写手","description":"负责写","model":"glm-5.3-flash","isDefault":false,"hasSoul":true,"busy":true},
        ])
    );
    assert_eq!(requests(&seen), ["GET /api/profiles".to_string()]);

    // Hermes 网关自己没有这个接口（实测回 404）
    let (base_url, _) = spawn_mock(|_| (404, "Not Found".to_string())).await;
    assert_eq!(fetch_gateway_bots(&Client::new(), &node(&base_url, None)).await, None);
}

#[tokio::test]
async fn multiplex_state_comes_from_the_gateway_not_only_from_config() {
    let dir = TempDir::new("multiplex-state");
    let home = dir.home();
    write(&home.join("profiles/coder/.env"), "X=1\n");

    // 配置里没写（新版默认开启），问网关：通
    let (base_url, seen) = spawn_mock(|line| match line {
        line if line.starts_with("GET /p/coder/v1/models") => (200, "{\"data\":[]}".to_string()),
        _ => (404, "{}".to_string()),
    })
    .await;
    let state = list_bots_workspace_in(&[], &Client::new(), &node(&base_url, None), &home).await;
    assert!(state.is_local_gateway && state.multiplex_enabled);
    assert_eq!(state.bots.iter().map(|bot| bot.id.as_str()).collect::<Vec<_>>(), ["default", "coder"]);
    // 先问一次网关有没有分身目录接口（没有），再问 coder 路由通不通
    assert_eq!(requests(&seen), ["GET /api/profiles", "GET /p/coder/v1/models"]);

    // 配置里写了 true，但网关其实没在路由：以网关为准
    write(&home.join("config.yaml"), "gateway:\n  multiplex_profiles: true\n");
    let (base_url, _) = spawn_mock(|line| match line {
        line if line.starts_with("GET /p/coder/v1/models") => (404, "{\"error\":\"Unknown or unconfigured profile\",\"code\":\"profile_unknown\"}".to_string()),
        _ => (404, "{}".to_string()),
    })
    .await;
    let state = list_bots_workspace_in(&[], &Client::new(), &node(&base_url, None), &home).await;
    assert!(!state.multiplex_enabled);

    // 网关回 401：它认得这个分身、只是要分身自己的密钥，路由是在的。
    // 配置里没有 multiplex_profiles，结论只能来自这一次问答
    fs::remove_file(home.join("config.yaml")).unwrap();
    let (base_url, _) = spawn_mock(|line| match line {
        line if line.starts_with("GET /p/coder/v1/models") => (401, "{}".to_string()),
        _ => (200, "{}".to_string()),
    })
    .await;
    let state = list_bots_workspace_in(&[], &Client::new(), &node(&base_url, None), &home).await;
    assert!(state.multiplex_enabled);
    assert_eq!(state.unauthorized_bot.as_deref(), Some("coder"));
    let (base_url, seen) = spawn_mock(|_| (200, "{}".to_string())).await;
    list_bots_workspace_in(&["coder".into()], &Client::new(), &node(&base_url, None), &home).await;
    assert_eq!(requests(&seen), ["GET /api/profiles"]);

    // 网关没开：问不出结论，退回配置
    write(&home.join("config.yaml"), "gateway:\n  multiplex_profiles: true\n");
    let closed = format!("http://127.0.0.1:{}", crate::test_support::unique_port());
    assert!(list_bots_workspace_in(&[], &Client::new(), &node(&closed, None), &home).await.multiplex_enabled);
    fs::remove_file(home.join("config.yaml")).unwrap();
    assert!(!list_bots_workspace_in(&[], &Client::new(), &node(&closed, None), &home).await.multiplex_enabled);

    // 远端节点：读不到那边的目录，网关接口说了算；没有接口就只有 default
    let mut remote = node(&base_url, Some("ssh -N -L 18642:127.0.0.1:8642 u@h"));
    let (base_url, seen) = spawn_mock(|line| match line {
        line if line.starts_with("GET /api/profiles") => (200, "{\"profiles\":[{\"name\":\"default\"},{\"name\":\"coder\"}]}".to_string()),
        line if line.starts_with("GET /p/coder/v1/models") => (200, "{}".to_string()),
        _ => (404, "{}".to_string()),
    })
    .await;
    remote.base_url = base_url.clone();
    let state = list_bots_workspace_in(&[], &Client::new(), &remote, &home).await;
    assert!(!state.is_local_gateway && state.multiplex_enabled);
    assert_eq!(state.bots.iter().map(|bot| bot.id.as_str()).collect::<Vec<_>>(), ["default", "coder"]);
    assert_eq!(requests(&seen), ["GET /api/profiles", "GET /p/coder/v1/models"]);
    let (base_url, _) = spawn_mock(|_| (404, "Not Found".to_string())).await;
    remote.base_url = base_url;
    let state = list_bots_workspace_in(&[], &Client::new(), &remote, &home).await;
    assert_eq!(state.bots.len(), 1);
    assert_eq!((state.bots[0].id.as_str(), state.bots[0].name.as_str()), ("default", "Local Hermes"));
    assert!(!state.multiplex_enabled);
}

#[tokio::test]
async fn wait_until_served_stops_as_soon_as_the_gateway_routes_the_bot() {
    let (base_url, seen) = spawn_mock(|_| (200, "{}".to_string())).await;
    wait_until_served(&Client::new(), &node(&base_url, None), "coder", Duration::from_secs(5)).await;
    // 一问就通，没有多余的重试
    assert_eq!(requests(&seen).len(), 1);

    // 一直不通：等到时限就返回，不报错
    let (base_url, _) = spawn_mock(|_| (404, "{}".to_string())).await;
    let started = std::time::Instant::now();
    wait_until_served(&Client::new(), &node(&base_url, None), "coder", Duration::from_millis(1200)).await;
    assert!(started.elapsed() >= Duration::from_millis(1200));
}

#[test]
fn soul_is_read_from_the_bots_own_directory() {
    let dir = TempDir::new("soul");
    let home = dir.home();
    write(&home.join("SOUL.md"), "# 主分身\n");
    write(&home.join("profiles/coder/SOUL.md"), "# coder\n");
    assert_eq!(read_local_bot_soul_in(&home, "default").unwrap(), "# 主分身\n");
    assert_eq!(read_local_bot_soul_in(&home, "coder").unwrap(), "# coder\n");
    assert_eq!(read_local_bot_soul_in(&home, "ghost").unwrap(), "");
    assert!(read_local_bot_soul_in(&home, "../SOUL.md").is_err());
}

#[cfg(unix)]
#[test]
fn find_executable_skips_plain_files_and_missing_dirs() {
    let dir = TempDir::new("cli");
    let script = dir.join("bin/hermes");
    write(&script, "#!/bin/sh\n");
    assert_eq!(find_executable_in([dir.join("missing"), dir.join("bin")], "hermes"), None);
    let mut perms = fs::metadata(&script).unwrap().permissions();
    use std::os::unix::fs::PermissionsExt;
    perms.set_mode(0o755);
    fs::set_permissions(&script, perms).unwrap();
    assert_eq!(find_executable_in([dir.join("missing"), dir.join("bin")], "hermes"), Some(script));
}
