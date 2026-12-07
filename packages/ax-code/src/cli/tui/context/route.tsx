import { createMemo, createStore, flush, reconcile } from "solid-js"
import type { JSX } from "ax-tui/solid"
import { createSimpleContext } from "./helper"
import { pickFirstEnvValue } from "../util/env"
import { parseInitialRoutePayload, type Route } from "./route-util"

export type { Route } from "./route-util"

function parseInitialRoute(raw?: string): Route {
  return parseInitialRoutePayload(raw)
}

export const { use: useRoute, provider: RouteProvider } = createSimpleContext({
  name: "Route",
  init: () => {
    const [store, setStore] = createStore<Route>(
      parseInitialRoute(pickFirstEnvValue({ env: process.env, names: ["AX_CODE_ROUTE", "OPENCODE_ROUTE"] })),
    )

    return {
      get data() {
        return store
      },
      navigate(route: Route) {
        // Replace the route object instead of shallow-merging: a plain
        // setStore(route) keeps keys absent from the new route (e.g. a stale
        // initialPrompt from a fork), leaking them into every later navigation.
        setStore(reconcile(route))
        flush()
      },
    }
  },
})

export function useRouteData<T extends Route["type"]>(type: T) {
  const route = useRoute()
  return route.data as Extract<Route, { type: typeof type }>
}

export function RouteOutlet(props: { home: JSX.Element; session: JSX.Element }): JSX.Element {
  const route = useRoute()
  // Reconcile one screen inside a stable container, including when Home
  // returns multiple renderables and the session is still loading.
  const view = createMemo(() => (route.data.type === "home" ? props.home : props.session), { sync: true })
  return (
    <box width="100%" height="100%">
      {view()}
    </box>
  )
}
