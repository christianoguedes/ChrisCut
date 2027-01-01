import type { Msgs } from "./types.js";

/** The editor's tools for programs outside it (MCP): the line in Settings › AI assistants and the server's answers. */
export default {
  "externalMcp.title": { en: "Other programs (MCP)", pt: "Outros programas (MCP)", es: "Otros programas (MCP)", zh: "其他程序（MCP）" },
  "externalMcp.tip": {
    en: "Lets an assistant you run outside ChrisCut (a terminal, a code editor, another app) edit the project that is open here, with the same tools as the chat. Only programs on this computer that have the key; every change can be undone here with Ctrl+Z.",
    pt: "Deixa um assistente que você roda fora do ChrisCut (um terminal, um editor de código, outro app) editar o projeto aberto aqui, com as mesmas ferramentas do chat. Só programas deste computador que tenham a chave; toda mudança pode ser desfeita aqui com Ctrl+Z.",
    es: "Permite que un asistente que ejecutas fuera de ChrisCut (una terminal, un editor de código, otra app) edite el proyecto abierto aquí, con las mismas herramientas del chat. Solo programas de esta computadora que tengan la clave; cada cambio se puede deshacer aquí con Ctrl+Z.",
    zh: "让你在 ChrisCut 之外运行的助手（终端、代码编辑器或其他应用）用与聊天相同的工具编辑这里打开的项目。仅限本机上持有密钥的程序；每次更改都可以在这里用 Ctrl+Z 撤销。",
  },
  "externalMcp.ready": {
    en: "Listening: {tools} tools for the project that is open",
    pt: "No ar: {tools} ferramentas para o projeto aberto",
    es: "Activo: {tools} herramientas para el proyecto abierto",
    zh: "已就绪：为当前打开的项目提供 {tools} 个工具",
  },
  "externalMcp.starting": { en: "Starting…", pt: "Iniciando…", es: "Iniciando…", zh: "正在启动…" },
  "externalMcp.portBusy": {
    en: "Port {port} is in use by another program (another ChrisCut window?). Close it, or choose another port.",
    pt: "A porta {port} está em uso por outro programa (outra janela do ChrisCut?). Feche-o ou escolha outra porta.",
    es: "El puerto {port} está en uso por otro programa (¿otra ventana de ChrisCut?). Ciérralo o elige otro puerto.",
    zh: "端口 {port} 已被其他程序占用（另一个 ChrisCut 窗口？）。请关闭它，或选择其他端口。",
  },
  "externalMcp.badPort": { en: "The port is a whole number from 1024 to 65535.", pt: "A porta é um número inteiro de 1024 a 65535.", es: "El puerto es un número entero de 1024 a 65535.", zh: "端口必须是 1024 到 65535 之间的整数。" },
  "externalMcp.port": { en: "Port", pt: "Porta", es: "Puerto", zh: "端口" },
  "externalMcp.copy": {
    en: "Copy the connection (address and key, as the JSON most assistants take)",
    pt: "Copiar a conexão (endereço e chave, no JSON que a maioria dos assistentes aceita)",
    es: "Copiar la conexión (dirección y clave, en el JSON que aceptan la mayoría de los asistentes)",
    zh: "复制连接信息（地址和密钥，大多数助手接受的 JSON 格式）",
  },
  "externalMcp.copyCommand": {
    en: "Copy the command that adds it to Claude Code",
    pt: "Copiar o comando que adiciona ao Claude Code",
    es: "Copiar el comando que lo agrega a Claude Code",
    zh: "复制将其添加到 Claude Code 的命令",
  },
  "externalMcp.copied": { en: "Copied. The key is a password: paste it only into your assistant's settings.", pt: "Copiado. A chave é uma senha: cole só nas configurações do seu assistente.", es: "Copiado. La clave es una contraseña: pégala solo en la configuración de tu asistente.", zh: "已复制。密钥相当于密码：只粘贴到你的助手设置中。" },
  "externalMcp.newKey": { en: "New key", pt: "Nova chave", es: "Nueva clave", zh: "新密钥" },
  "externalMcp.newKeyConfirm": {
    en: "Make a new key? Programs that use the current one stop working until you give them the new one.",
    pt: "Criar uma nova chave? Os programas que usam a atual param de funcionar até receberem a nova.",
    es: "¿Crear una nueva clave? Los programas que usan la actual dejan de funcionar hasta recibir la nueva.",
    zh: "要生成新密钥吗？使用当前密钥的程序将停止工作，直到你把新密钥交给它们。",
  },
  "externalMcp.newKeyDone": { en: "New key made", pt: "Nova chave criada", es: "Nueva clave creada", zh: "已生成新密钥" },
} satisfies Msgs;
