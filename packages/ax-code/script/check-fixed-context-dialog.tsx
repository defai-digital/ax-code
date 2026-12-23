// Exercise real Solid dialogs with the native renderer and isolated user state.
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import { writeSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import type { ParentProps } from "solid-js"

const state = await fs.mkdtemp(path.join(os.tmpdir(), "ax-code-fixed-dialog-"))
process.env.XDG_STATE_HOME = state
process.env.XDG_CONFIG_HOME = state
process.env.XDG_DATA_HOME = state
process.env.AX_CODE_DISABLE_PROJECT_CONFIG = "true"
const { testRender } = await import("ax-tui/solid")
const { MouseButton } = await import("ax-tui")
const { KVProvider, useKV } = await import("../src/cli/tui/context/kv")
const { TuiConfigProvider } = await import("../src/cli/tui/context/tui-config")
const { LanguageProvider } = await import("../src/cli/tui/context/language")
const { ThemeProvider } = await import("../src/cli/tui/context/theme")
const { KeybindProvider } = await import("../src/cli/tui/context/keybind")
const { ToastProvider } = await import("../src/cli/tui/ui/toast")
const { DialogProvider, DialogStack, useDialog } = await import("../src/cli/tui/ui/dialog")
const { CommandProvider } = await import("../src/cli/tui/component/dialog-command")
const { DialogAlert } = await import("../src/cli/tui/ui/dialog-alert")
const { DialogConfirm } = await import("../src/cli/tui/ui/dialog-confirm")
const { DialogPrompt } = await import("../src/cli/tui/ui/dialog-prompt")
const { DialogSelect } = await import("../src/cli/tui/ui/dialog-select")
const { FixedContextDialog } = await import("../src/cli/tui/component/dialog-fixed-context")
const { createEffect } = await import("solid-js")

let dialog!: ReturnType<typeof useDialog>
let ready = false
function Controls() {
  dialog = useDialog()
  const kv = useKV()
  createEffect(() => {
    ready = kv.ready
  })
  return null
}
function Providers(props: ParentProps) {
  return (
    <KVProvider>
      <TuiConfigProvider config={{}}>
        <LanguageProvider>
          <ToastProvider>
            <ThemeProvider mode="dark">
              <KeybindProvider>
                <DialogProvider>
                  <CommandProvider>
                    <Controls />
                    {props.children}
                    <DialogStack />
                  </CommandProvider>
                </DialogProvider>
              </KeybindProvider>
            </ThemeProvider>
          </ToastProvider>
        </LanguageProvider>
      </TuiConfigProvider>
    </KVProvider>
  )
}

try {
  for (const [width, height] of [
    [50, 24],
    [80, 30],
  ]) {
    ready = false
    const setup = await testRender(() => <Providers />, { width, height })
    const pressEscape = () =>
      setup.renderer.keyInput.processParsedKey({
        name: "escape",
        ctrl: false,
        meta: false,
        shift: false,
        option: false,
        number: false,
        sequence: "\x1b",
        raw: "\x1b",
        eventType: "press",
        source: "raw",
      })
    try {
      const deadline = Date.now() + 5000
      while (!ready && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 5))
        await setup.flush()
        await setup.renderOnce()
      }
      assert(ready)
      let requests = 0
      let requestSignal: AbortSignal | undefined
      let resolve!: (value: {
        answer: string
        cache: { status: "HIT" }
        contextDigest: string
        providerID: string
        modelID: string
      }) => void
      dialog.replace(() => (
        <FixedContextDialog
          model="trust/model"
          directory="/workspace"
          run={async (files, question, signal) => {
            requests++
            assert.deepEqual(files, ["value.py"])
            assert.equal(question, "What does it return?")
            requestSignal = signal
            return new Promise((r) => {
              resolve = r
            })
          }}
        />
      ))
      await setup.flush()
      await setup.renderOnce()
      assert(setup.captureCharFrame().includes("Ask about fixed files"))
      await setup.mockInput.typeText("value.py")
      await new Promise((r) => setTimeout(r, 30))
      setup.mockInput.pressKey("RETURN")
      await new Promise((r) => setTimeout(r, 30))
      await setup.flush()
      await setup.renderOnce()
      assert(setup.captureCharFrame().includes("Question about selected files"), setup.captureCharFrame())
      await setup.mockInput.typeText("What does it return?")
      setup.mockInput.pressKey("RETURN")
      await new Promise((r) => setTimeout(r, 30))
      await setup.flush()
      await setup.renderOnce()
      assert(setup.captureCharFrame().includes("Asking AX Trust"))
      resolve({
        answer: [
          "It returns 43.",
          ...Array.from({ length: 38 }, (_, index) => `Answer line ${index + 2}.`),
          "Answer complete.",
        ].join("\n"),
        cache: { status: "HIT" },
        contextDigest: "hash",
        providerID: "trust",
        modelID: "model",
      })
      await setup.flush()
      await setup.renderOnce()
      assert(setup.captureCharFrame().includes("It returns 43."))
      assert(setup.captureCharFrame().includes("cache: HIT"))
      assert(!setup.captureCharFrame().includes("Answer complete."), "long answer did not overflow")
      // Drive terminal key input without mouse focus so the entire answer stays
      // accessible when mouse support is disabled.
      setup.mockInput.pressArrow("down")
      await setup.flush()
      await setup.renderOnce()
      assert(!setup.captureCharFrame().includes("It returns 43."), "Down did not scroll the answer")
      setup.mockInput.pressArrow("up")
      await setup.flush()
      await setup.renderOnce()
      assert(setup.captureCharFrame().includes("It returns 43."), "Up did not return to the answer start")
      for (let page = 0; page < 10; page++) setup.mockInput.pressKey("\u001b[6~")
      await setup.flush()
      await setup.renderOnce()
      assert(setup.captureCharFrame().includes("Answer complete."), "PageDown could not reach the answer end")
      setup.mockInput.pressKey("\u001b[5~")
      await setup.flush()
      await setup.renderOnce()
      assert(!setup.captureCharFrame().includes("Answer complete."), "PageUp did not scroll the answer")
      setup.mockInput.pressKey("HOME")
      await setup.flush()
      await setup.renderOnce()
      assert(setup.captureCharFrame().includes("It returns 43."), "Home did not return to the answer start")
      setup.mockInput.pressKey("END")
      await setup.flush()
      await setup.renderOnce()
      assert(setup.captureCharFrame().includes("Answer complete."), "End did not reach the answer end")
      setup.mockInput.pressKey("r")
      await setup.flush()
      await setup.renderOnce()
      assert(
        setup.captureCharFrame().includes("Question about selected files"),
        "repeat did not restore question input",
      )
      setup.mockInput.pressKey("RETURN")
      await new Promise((r) => setTimeout(r, 30))
      await setup.flush()
      await setup.renderOnce()
      assert.equal(requests, 2, "repeat did not focus the question input for resubmission")
      setup.mockInput.pressKey("ESCAPE")
      await new Promise((r) => setTimeout(r, 150))
      await setup.flush()
      await setup.renderOnce()
      assert(requestSignal?.aborted, "closing did not cancel")
      resolve({
        answer: "Late answer",
        cache: { status: "HIT" },
        contextDigest: "hash",
        providerID: "trust",
        modelID: "model",
      })
      await setup.flush()
      await setup.renderOnce()
      assert.equal(dialog.stack.length, 0)
      assert(!setup.captureCharFrame().includes("Late answer"))

      const pendingConfirm = Promise.withResolvers<void>()
      let confirmations = 0
      let confirmedValue: string | undefined
      dialog.replace(() => (
        <DialogPrompt
          title="Pending question"
          value="Question draft"
          onConfirm={async (value) => {
            confirmations++
            confirmedValue = value
            await pendingConfirm.promise
          }}
        />
      ))
      await setup.flush()
      await setup.renderOnce()
      await setup.mockInput.typeText("!")
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      const failures: string[] = []
      if (confirmations !== 1) failures.push(`pending prompt submitted ${confirmations} times`)
      assert.equal(confirmedValue, "Question draft!", "editing continued before the prefilled prompt value")
      dialog.clear()
      dialog.replace(() => (
        <FixedContextDialog
          model="trust/model"
          run={async () => {
            throw new Error("Replacement dialog must not submit")
          }}
        />
      ))
      await setup.flush()
      await setup.renderOnce()
      pendingConfirm.resolve()
      await setup.flush()
      await setup.renderOnce()
      if (!setup.captureCharFrame().includes("Ask about fixed files")) {
        failures.push("late prompt completion closed the replacement question dialog")
      }
      if (failures.length) writeSync(2, failures.join("\n") + "\n")
      assert.deepEqual(failures, [])
      dialog.clear()

      let retries = 0
      dialog.replace(() => (
        <DialogPrompt
          title="Retry question"
          onConfirm={async () => {
            retries++
            if (retries === 1) throw new Error("Try again")
          }}
        />
      ))
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      await setup.renderOnce()
      assert(setup.captureCharFrame().includes("Retry question"), "failed confirmation closed its prompt")
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      await setup.renderOnce()
      assert.equal(retries, 2, "failed confirmation prevented retry")
      assert.equal(dialog.stack.length, 0, "successful retry did not close its prompt")

      let cancelledSubmissions = 0
      dialog.replace(() => <DialogPrompt title="Cancelled question" onConfirm={() => cancelledSubmissions++} />)
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressKey("RETURN")
      dialog.clear()
      await setup.flush()
      assert.equal(cancelledSubmissions, 0, "closed prompt still started its deferred confirmation")

      dialog.replace(() => <DialogPrompt title="Superseded question" onConfirm={() => cancelledSubmissions++} />)
      await setup.flush()
      await setup.renderOnce()
      setup.mockInput.pressKey("RETURN")
      dialog.replace(() => <DialogPrompt title="Replacement question" />)
      await setup.flush()
      await setup.renderOnce()
      assert.equal(cancelledSubmissions, 0, "replaced prompt still started its deferred confirmation")
      assert(setup.captureCharFrame().includes("Replacement question"), "stale confirmation closed the replacement")

      let accepted = 0
      dialog.replace(() => (
        <DialogConfirm title="Original confirmation" message="Continue?" onConfirm={() => accepted++} />
      ))
      await setup.flush()
      dialog.replace(() => <DialogPrompt title="New question" />)
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      await setup.renderOnce()
      assert.equal(accepted, 0, "Enter invoked a superseded confirmation")
      assert(setup.captureCharFrame().includes("New question"), "superseded confirmation closed the replacement")

      dialog.replace(() => (
        <DialogConfirm
          title="Continue to the next dialog"
          message="Continue?"
          onConfirm={() => {
            accepted++
            dialog.replace(() => <DialogPrompt title="Follow-up question" />)
          }}
        />
      ))
      await setup.flush()
      setup.mockInput.pressKey("RETURN")
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      await setup.renderOnce()
      assert.equal(accepted, 1, "confirmation fired more than once before the next render")
      assert(setup.captureCharFrame().includes("Follow-up question"), "confirming closed the next dialog")

      const confirmation = DialogConfirm.show(dialog, "Behind menu", "Proceed?")
      await setup.flush()
      dialog.contextMenu.openAt({ kind: "clipboard", x: 1, y: 1, copy: true, paste: false })
      await setup.flush()
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      assert.equal(dialog.contextMenu.current, undefined)
      assert.equal(dialog.stack.length, 1, "closing a context menu accepted the confirmation underneath")
      pressEscape()
      assert.equal(await confirmation, undefined)

      let followUpAccepted = 0
      dialog.replace(() => (
        <DialogConfirm
          title="Start action"
          message="Continue?"
          onConfirm={() =>
            dialog.replace(() => (
              <DialogConfirm title="Final check" message="Proceed?" onConfirm={() => followUpAccepted++} />
            ))
          }
        />
      ))
      await setup.flush()
      setup.mockInput.pressKey("RETURN")
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      assert.equal(followUpAccepted, 0, "repeated Enter accepted the follow-up confirmation")
      setup.renderer.keyInput.processParsedKey({
        name: "return",
        ctrl: false,
        meta: false,
        shift: false,
        option: false,
        number: false,
        sequence: "\r",
        raw: "\r",
        eventType: "repeat",
        repeated: true,
        source: "kitty",
      })
      await setup.flush()
      assert.equal(followUpAccepted, 0, "holding Enter accepted the follow-up confirmation")
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      assert.equal(followUpAccepted, 1, "fresh Enter did not accept the follow-up confirmation")

      dialog.replace(() => <DialogSelect title="Filter items" options={[{ value: 1, title: "Test" }]} />)
      await setup.flush()
      await setup.renderOnce()
      await setup.mockInput.typeText("te")
      await setup.flush()
      pressEscape()
      assert.equal(dialog.stack.length, 1, "Escape closed a filtered picker instead of clearing search")
      pressEscape()
      assert.equal(dialog.stack.length, 0, "second Escape did not close the cleared picker")

      let selections = 0
      const showPicker = () =>
        dialog.replace(() => (
          <DialogSelect
            title="Choose an option"
            options={[{ value: 1, title: "Select me" }]}
            onSelect={() => selections++}
          />
        ))
      showPicker()
      await setup.flush()
      setup.mockInput.pressArrow("down")
      setup.mockInput.pressKey("RETURN")
      pressEscape()
      await setup.flush()
      assert.equal(selections, 0, "dismissed picker still started its deferred selection")

      selections = 0
      showPicker()
      await setup.flush()
      setup.mockInput.pressArrow("down")
      dialog.replace(() => <DialogPrompt title="Question after picker" />)
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      await setup.renderOnce()
      assert.equal(selections, 0, "Enter invoked a superseded picker")
      assert(setup.captureCharFrame().includes("Question after picker"), setup.captureCharFrame())

      const alert = DialogAlert.show(dialog, "Original alert", "Read this")
      await setup.flush()
      dialog.replace(() => <DialogPrompt title="Question after alert" />)
      setup.mockInput.pressKey("RETURN")
      await setup.flush()
      await setup.renderOnce()
      await alert
      assert(setup.captureCharFrame().includes("Question after alert"), "Enter closed the alert replacement")

      dialog.clear()
      await setup.flush()
      let closedBeforeRender = 0
      dialog.replace(
        () => <DialogPrompt title="Opened then dismissed" />,
        () => closedBeforeRender++,
      )
      pressEscape()
      await setup.flush()
      assert.equal(dialog.stack.length, 0, "Escape did not dismiss a dialog queued in the same turn")
      assert.equal(closedBeforeRender, 1, "the queued dialog did not close exactly once")

      dialog.replace(() => <DialogPrompt title="Before backdrop press" />)
      await setup.flush()
      await setup.renderOnce()
      await setup.mockMouse.pressDown(0, 0, MouseButton.LEFT)
      dialog.replace(() => <DialogPrompt title="After backdrop press" />)
      await setup.flush()
      await setup.renderOnce()
      await setup.mockMouse.release(0, 0, MouseButton.LEFT)
      await setup.flush()
      await setup.renderOnce()
      assert(setup.captureCharFrame().includes("After backdrop press"), "a stale backdrop press closed a new dialog")

      for (const [key, expected] of [
        ["RETURN", true],
        ["RIGHT", false],
        ["DISMISS", undefined],
      ] as const) {
        const choice = DialogConfirm.show(dialog, "Choose an action", "Continue?")
        await setup.flush()
        if (key === "RIGHT") {
          setup.mockInput.pressArrow("right")
          setup.mockInput.pressKey("RETURN")
        } else if (key === "DISMISS") {
          setup.mockInput.pressKey("c", { ctrl: true })
        } else {
          setup.mockInput.pressKey(key)
        }
        await setup.flush()
        assert.equal(dialog.stack.length, 0, `${key} left the confirmation open`)
        assert.equal(await choice, expected, `${key} returned the wrong confirmation result`)
      }
    } finally {
      setup.renderer.destroy()
    }
  }
  console.log(
    "Fixed-context native dialogs passed: file/question input, keyboard scrolling, repeat/cancel, single submission, retry and replacement ownership at 50/80 columns.",
  )
} finally {
  await fs.rm(state, { recursive: true, force: true })
}
