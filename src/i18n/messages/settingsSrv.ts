import type { Msgs } from "./types.js";

export default {
  "settingsSrv.badCaptionStyle": { en: "this caption style cannot be saved", pt: "este estilo de legenda não pode ser salvo", es: "este estilo de subtítulo no se puede guardar", zh: "无法保存此字幕样式" },
  "settingsSrv.badAccel": { en: "unknown performance option: {acceleration}", pt: "opção de desempenho desconhecida: {acceleration}", es: "opción de rendimiento desconocida: {acceleration}", zh: "未知的性能选项：{acceleration}" },
  "settingsSrv.fullPath": { en: "use the folder's full path (for example D:\\\\Recursos)", pt: "use o caminho completo da pasta (por exemplo D:\\Recursos)", es: "usa la ruta completa de la carpeta (por ejemplo D:\\\\Recursos)", zh: "请使用文件夹的完整路径（例如 D:\\\\Recursos）" },
  "settingsSrv.noKeyToTest": { en: "No saved key to test.", pt: "Nenhuma chave salva para testar.", es: "No hay ninguna clave guardada para probar.", zh: "没有可测试的已保存密钥。" },
  "settingsSrv.noElEnv": { en: "the ELEVENLABS_API_KEY variable is not set", pt: "a variável ELEVENLABS_API_KEY não está definida", es: "la variable ELEVENLABS_API_KEY no está definida", zh: "未设置 ELEVENLABS_API_KEY 变量" },
  "settingsSrv.noSuchKey": { en: "this key does not exist", pt: "essa chave não existe", es: "esta clave no existe", zh: "此密钥不存在" },
  "settingsSrv.keyProblem": { en: "Key has a problem: {message}.", pt: "Chave com problema: {message}.", es: "La clave tiene un problema: {message}.", zh: "密钥有问题：{message}。" },
  "settingsSrv.cantTest": { en: "Could not test: {message}.", pt: "Não deu para testar: {message}.", es: "No se pudo probar: {message}.", zh: "无法测试：{message}。" },
  "settingsSrv.elUnreachable": { en: "Could not reach ElevenLabs: {message}", pt: "Não consegui falar com a ElevenLabs: {message}", es: "No pude comunicarme con ElevenLabs: {message}", zh: "无法连接 ElevenLabs：{message}" },
  "settingsSrv.noSpaces": { en: "the key cannot have spaces", pt: "a chave não pode ter espaços", es: "la clave no puede tener espacios", zh: "密钥中不能有空格" },
  "settingsSrv.pasteEl": { en: "paste the ElevenLabs key", pt: "cole a chave da ElevenLabs", es: "pega la clave de ElevenLabs", zh: "请粘贴 ElevenLabs 密钥" },
  "settingsSrv.badKey": { en: "Invalid key or no permission.", pt: "Chave inválida ou sem permissão.", es: "Clave no válida o sin permiso.", zh: "密钥无效或没有权限。" },
  "settingsSrv.cantTestKey": { en: "Could not test the key: {message}", pt: "Não consegui testar a chave: {message}", es: "No pude probar la clave: {message}", zh: "无法测试密钥：{message}" },
} satisfies Msgs;
