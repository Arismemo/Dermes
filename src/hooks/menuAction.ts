export const MENU_ACTION_EVENT = "dermes://menu-action";

/** 原生菜单发来的动作。shortcut 带上键名，其余三种没有 */
export interface MenuAction {
  kind: "shortcut" | "compute" | "settings" | "config";
  key: string | null;
  shift: boolean;
}

type Unlisten = () => unknown;

/**
 * 订阅一个原生事件，返回退订函数。订阅失败就当没有这个通道，window 事件照常可用。
 * 登记完成之前就退订的话，等它登记好马上撤掉，期间到达的事件也不处理
 */
export function subscribeNativeEvent<T>(
  listen: (handler: (event: { payload: T }) => void) => Promise<Unlisten>,
  route: (payload: T) => void
): () => void {
  let live = true;
  let unlisten: Unlisten | undefined;
  // 退订是异步的，页面正在关闭时可能失败，不值得报出来
  const release = (stop: Unlisten) => {
    void Promise.resolve().then(stop).catch(() => {});
  };
  void Promise.resolve()
    .then(() => listen((event) => { if (live) route(event.payload); }))
    .then((stop) => {
      if (live) unlisten = stop;
      else release(stop);
    })
    .catch(() => {});
  return () => {
    live = false;
    if (unlisten) release(unlisten);
    unlisten = undefined;
  };
}

export const subscribeMenuActions = subscribeNativeEvent<MenuAction>;
