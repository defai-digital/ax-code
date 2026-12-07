import { createContext, useContext, type ParentProps } from "solid-js"

export function createSimpleContext<T, Props extends Record<string, any>>(input: {
  name: string
  init: ((input: Props) => T) | (() => T)
}) {
  const Context = createContext<T>()

  return {
    provider: (props: ParentProps<Props>) => {
      const init = input.init(props)
      return <Context value={init}>{props.children}</Context>
    },
    use() {
      const value = useContext(Context)
      if (!value) throw new Error(`${input.name} context must be used within a context provider`)
      return value
    },
  }
}
