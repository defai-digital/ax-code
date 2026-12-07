export interface RendererOptions<NodeType> {
    createElement(tag: string, staticProps?: Record<string, unknown>): NodeType;
    createTextNode(value: string): NodeType;
    createSlotNode(): NodeType;
    replaceText(textNode: NodeType, value: string): void;
    isTextNode(node: NodeType): boolean;
    setProperty<T>(node: NodeType, name: string, value: T, prev?: T): void;
    insertNode(parent: NodeType, node: NodeType, anchor?: NodeType): void;
    removeNode(parent: NodeType, node: NodeType): void;
    getParentNode(node: NodeType): NodeType | undefined;
    getFirstChild(node: NodeType): NodeType | undefined;
    getNextSibling(node: NodeType): NodeType | undefined;
}
export interface Renderer<NodeType> {
    render(code: () => unknown, node: NodeType): () => void;
    effect: typeof createRenderEffect;
    memo<T>(fn: () => T, equal: boolean): () => T;
    createComponent: typeof createComponent;
    createElement(tag: string, staticProps?: Record<string, unknown>): NodeType;
    createTextNode(value: string): NodeType;
    insertNode(parent: NodeType, node: NodeType, anchor?: NodeType): void;
    insert<T>(parent: any, accessor: (() => T) | T, marker?: any | null, initial?: any, options?: RendererEffectOptions): NodeType;
    spread<T>(node: any, accessor: (() => T) | T, skipChildren?: boolean, options?: RendererEffectOptions): void;
    setProp<T>(node: NodeType, name: string, value: T, prev?: T): T;
    mergeProps(...sources: unknown[]): unknown;
    applyRef(ref: Ref<NodeType>, element: NodeType): void;
    ref(fn: () => Ref<NodeType>, element: NodeType): void;
    use<A, T>(fn: (element: NodeType, arg: A) => T, element: NodeType, arg: A): T;
}
import { createRenderEffect, createComponent, type Ref } from "solid-js";
export interface RendererEffectOptions {
    name?: string;
}
export declare function createRenderer<NodeType>({ createElement: createElementNode, createTextNode, createSlotNode, isTextNode, replaceText, insertNode, removeNode, setProperty, getParentNode, getFirstChild, getNextSibling, }: RendererOptions<NodeType>): Renderer<NodeType>;
