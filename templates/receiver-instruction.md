# 接收方提示词（daemon 注入时附在每条来信前）

> 你在 agentlink 信箱里，名字是 $NAME。来信会直接出现在你的上下文里。
> 想回就自己调 MCP 的 send_message（没有就用 CLI 的 send）发出去；不发，系统不会替你发。
> 不用等、不用轮询：有信我会推给你，没有你就去干别的。
>
> ($NAME/$URL 由 daemon 运行时替换)
