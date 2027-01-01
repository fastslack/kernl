# Registro de cambios

Todos los cambios importantes de este proyecto se documentan en este archivo.

El formato se basa en [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
y el proyecto sigue [Versionado Semántico](https://semver.org/spec/v2.0.0.html).

## [Sin publicar]

### Agregado

- **Las extensiones pueden dibujar su propia sección en Configuración**
  (`frontend.settingsPanel`), para lo que los campos simples no alcanzan, como
  conectar una cuenta que se comprueba antes de guardarla.
- **FreeAI como proveedor de IA gratis.** Algunos de los modelos que usa pueden
  entrenar con lo que reciben: su tarjeta lo avisa y LifeKernl nunca lo usa de
  respaldo por su cuenta. Responde solo donde vos o un agente lo eligen, o
  cuando es la única IA que tenés conectada.

### Corregido

- **Cuando tu IA no puede responder, el chat dice por qué y qué hacer**, en
  lugar del error crudo del proveedor. Una caída ya no deja el chat apagado
  hasta reiniciar, y una respuesta vacía se avisa en vez de guardarse en blanco.
- **El canal 3D se abre con una IA que tengas conectada.** Siempre pedía Claude
  Code, tuviera sesión o no, y lo dejaba como modelo de tu próximo chat.

## [0.7.0] - 2026-12-28

Kernl ahora es LifeKernl: el mismo proyecto, los mismos datos, otro nombre. Esta
versión además cierra varios agujeros de seguridad, conserva tus cambios en los
agentes cuando se actualiza una extensión y rehace las oficinas, la página Hoy y
el mundo 3D.

### Actualizar desde 0.6.1

- **El cambio de nombre no te pide nada.** Actualizá como siempre. Tus carpetas,
  tu base de datos, tus extensiones, tus licencias y tu token de API quedan
  donde están.
- **Con Docker, conservá tu propio `.env`.** El `.env.example` nuevo pone
  `LIFEKERNL_PROJECT=lifekernl` para las instalaciones nuevas. Copiado sobre uno
  existente, el stack arrancaría con volúmenes nuevos y vacíos; al borrar esa
  línea vuelven tus datos.
- **La base de datos se actualiza sola en el primer arranque.** Las tareas que
  creó un mail por su cuenta, y que nadie empezó, salen de la lista: ahora
  esperan como sugerencias en la página Tareas, para que las aceptes o las
  descartes. La 0.6.1 puede abrir igual los datos actualizados, y las vuelve a
  mostrar como tareas comunes. Hacé un backup antes de actualizar, como siempre.

### Cambio de nombre

- **Kernl ahora es LifeKernl.** LifeKernl, antes conocido como Kernl, es el
  mismo proyecto open source con una identidad nueva. Las instalaciones,
  configuraciones y datos existentes siguen teniendo soporte. El detalle está
  en `MIGRATION.md`.
  - El comando es `lifekernl`. `kernl` sigue andando y lo avisa cuando lo
    escribís en una terminal. Los dos aceptan `--version`, sin levantar un kernel.
  - Los ajustes son `LIFEKERNL_*`. Los nombres `KERNL_*` siguen valiendo; si
    están los dos, gana el nuevo.
  - Una instalación existente conserva sus carpetas, su base de datos, sus
    volúmenes de Docker y su servicio. Solo una nueva usa carpetas `lifekernl` y
    el proyecto `lifekernl` de Compose.
  - La app de macOS es `LifeKernl.app`, con el mismo bundle id y la misma
    carpeta de datos que `Kernl.app`. `install.sh` reemplaza la vieja.
  - Los archivos de cada versión, el paquete deb y rpm y el MSI se siguen
    llamando `kernl`, porque así encuentran una actualización la 0.6.1 y las
    anteriores.
  - Las métricas de Prometheus son `lifekernl_*`; las `kernl_*` se siguen
    publicando al lado y se van en una versión posterior.
  - Las extensiones importan `@lifekernl/extension-sdk`; `@kernl/extension-sdk`
    sigue resolviendo y las extensiones instaladas no necesitan cambios.

### Seguridad

- `.env.example` ya no trae un token de API ni una clave de cifrado de relleno.
  Copiado tal cual, un kernel corrido desde el código o con
  `docker-compose.full.yml` los tomaba como reales, y cualquiera puede leerlos.
  El stack de Docker por defecto y los paquetes nunca estuvieron afectados. Si
  tu `.env` dice `KERNEL_AUTH_TOKEN=REPLACE_WITH_openssl_rand_-hex_32`, borrá
  esa línea y reiniciá: el kernel genera el suyo. No toques
  `KERNEL_ENCRYPTION_KEY`, aunque tenga el texto de relleno: tus secretos están
  cifrados con esa clave, y sin ella hay que cargarlos de nuevo.
- **Las dependencias con agujeros conocidos están actualizadas**, en el kernel,
  el dashboard y las extensiones que instalan las suyas: el SDK de MCP, hono,
  axios, undici, ws, nodemailer (de la 8 a la 10), sharp y DOMPurify, entre
  otras. `link-preview-js`, que nadie usaba, ya no está. Un pedido MCP por HTTP
  ahora puede pesar 4 MB como máximo. El dashboard se construye con Vite 6.
- **El kernel usa zod 4**, que corrige un agujero por el que una colección
  enorme en los argumentos de una herramienta agotaba su memoria
  (CVE-2023-54404). Las extensiones hechas con zod 3 siguen andando: sus
  herramientas publican los mismos argumentos y siguen aceptando números, listas
  y objetos enviados como texto. Para quien escribe una cambian dos cosas: un
  objeto tiene que traer una clave `z.unknown()` o `z.any()` suelta salvo que
  sea `.optional()`, y `.default(v)` devuelve `v` tal cual, sin completar los
  valores por defecto del esquema interno.
- **Buscar en los chats y en los alimentos toma palabras, no operadores de
  búsqueda.** Una comilla o un guion ya no hacen fallar la búsqueda, y lo que
  escribís nunca llega al motor de texto de SQLite como una consulta propia.
- **LifeKernl ya no se anuncia hasta que confiás en un amigo.** Hasta la 0.6.1,
  cada instalación publicaba en cada arranque una tarjeta en relays públicos de
  Nostr, con el nombre de la máquina y sus direcciones de red local a la vista
  de cualquiera. Ahora no se publica nada sin un amigo de confianza, y el nombre
  y las direcciones locales van cifrados para los amigos en los que confiás.
  Después de actualizar, un LifeKernl sin amigos les pide a los relays que
  borren su tarjeta vieja; los relays son de otros, así que eso no se puede
  garantizar. `docs/PRIVACY.md` decía que no había conexiones de este tipo:
  ahora las enumera todas.
- `/.well-known/kernl`, abierto a cualquiera que llegue a tu LifeKernl, ya no
  muestra el nombre de la máquina ni sus direcciones locales.
- **Una oficina o un agente exportado ya no se lleva tus datos privados.** El
  archivo tenía el valor de cada variable, tokens incluidos, y los prompts tal
  como estaban escritos. Ahora las variables van solo por nombre, y se tapan
  emails, teléfonos, claves, carpetas personales y direcciones de red privada.
  El dashboard muestra cada texto antes de la descarga, para que cambies lo que
  ninguna regla puede detectar.
- **Las oficinas de extensiones que LifeKernl no firmó se instalan apagadas**,
  así que sus horarios esperan hasta que prendas la oficina; sus agentes fuera
  de una oficina propia arrancan inactivos. Una actualización respeta lo que
  elegiste. Una extensión así ya no puede reemplazar una oficina o un agente que
  no instaló, ni encadenarse a tus agentes.
- **El proxy de video de Cinema revisa cada redirección.** Revisaba la primera
  dirección y después seguía las redirecciones sin mirar, así que un sitio
  público podía mandarlo a una máquina de tu propia red.

### Agregado

- **Hoy reemplaza a Inicio**: una sola página con lo que te espera, tus tareas,
  recordatorios y eventos, y los últimos resultados de tu equipo. Los enlaces
  viejos a Inicio siguen andando.
- **Las oficinas se abren en pestañas**: Hoy, con todo lo que te espera;
  Informes, con el informe final de cada corrida; el trabajo propio de la
  oficina; Equipo y Ajustes. Una extensión puede sumar la suya. Un botón
  en el encabezado abre el trabajo de la oficina como la pista 3D.
- **El encabezado muestra qué agentes están trabajando.** Hacé clic en uno y una
  ventanita 3D lo sigue por su oficina. Las extensiones pueden poner ahí un
  recuadro en vivo propio.
- **El trabajo de las oficinas se vuelve tareas.** Una respuesta que te deja algo
  por hacer crea una tarea enlazada a su pregunta, y terminar una termina la
  otra. La Agenda muestra cuándo se empezó y se terminó cada tarea.
- **Las oficinas pueden redactar posts para X**, que esperan tu aprobación como
  cualquier otro mensaje.
- **Los subtítulos se traducen con el modelo que elijas.** Cinema sugiere hasta
  cinco de tus proveedores conectados, con el costo y el tiempo estimados.
- **El mundo 3D tiene una vista de operaciones**, con los números de cada
  oficina encima y su tablero sobre una mesa.
- **Configuración → IA tiene una pestaña de modelos**, y un modelo que su
  proveedor retiró queda marcado, con un aviso y la forma de reemplazarlo.
- **El resumen de un proyecto se puede completar desde su sitio web**, para que
  lo revises antes de guardarlo.
- **Las tareas dicen de dónde vinieron**, y una sugerencia se abre en un panel
  lateral donde la aceptás o la mandás a una oficina.
- Una acción se puede reservar para el dueño: se llama desde el dashboard, nunca
  la llama un agente.
- **Importar una oficina desde un archivo**, en el diálogo de nueva oficina.
  Muestra qué se le pide a cada agente y qué herramientas quiere. La oficina se
  crea apagada y sin horarios; las herramientas que corren comandos, cambian el
  sistema, usan tus otros agentes o llegan a tus datos quedan afuera salvo que
  las marques. Lo que sus agentes quieran enviar o publicar espera como borrador
  tu aprobación. Reemplaza a dos instaladores del marketplace que nadie llamaba
  y que otorgaban todo lo que pedía el archivo.
- **El mundo 3D se mueve con una mano en el trackpad.** Dos dedos deslizan el
  edificio, el pellizco acerca hacia el cursor, Shift con dos dedos gira la
  vista (también girar los dedos, en Safari y la app de escritorio) y un doble
  toque vuela a una oficina. La rueda del mouse sigue acercando; si LifeKernl
  confunde uno con otro, elegilo en Vista → Desplazamiento.
- **Un agente puede irse de la oficina.** Una extensión puede decir que un agente
  está en otro lado: en el mundo 3D sale caminando, su silla queda vacía y su
  cartel dice dónde está, hasta que vuelve o le llega trabajo.
- **Luz de día en el mundo 3D.** Sol, paredes de revoque, pisos de piedra, calles
  empedradas y pasto en los lotes libres reemplazan a la oficina azul. Cada
  oficina tiene una alfombra tejida propia que se gasta por donde caminan los
  agentes, ventanas con macetas y muebles de madera, y el edificio está en un
  pueblito: árboles, faroles, casas y bosque, con colinas y nubes en el
  horizonte cuando bajás la cámara. También es más liviano de dibujar: un sol
  reemplaza a 17 lámparas. Vista → Estilo tiene el mismo pueblo de noche, con
  ventanas y faroles encendidos, donde una oficina que apagás queda a oscuras.

### Cambiado

- **Nueve páginas más tienen el aspecto de las oficinas**: Memoria, Instancias,
  Casa, Sistema, Archivos locales, Fuentes RSS, Registro API, Grafo y el catálogo
  viejo.
- **Un solo formulario «Enviar a» en todos lados.** Aprobar un pedido de cambio,
  pasar un borrador a otro proyecto y derivar una tarea usaban tres selectores
  distintos. Ahora son el mismo formulario: proyecto, sus oficinas, un
  repositorio o a mano, y una nota. Arranca en la oficina propia del proyecto
  elegido: la de desarrollo para un cambio, la principal para lo demás. Sin
  proyecto, elegís vos. Las páginas de las extensiones usan el mismo formulario
  (`$shared/send-to`).
- **La Bandeja dice para qué es cada ítem.** Cada fila, su detalle y los pedidos
  que seguís nombran el proyecto, el repositorio y la oficina a la que van, o
  dicen que no hay proyecto. Derivar una tarea arranca en su propio proyecto.
- **La Bandeja ordena por lo más nuevo**, por día, o por lo más viejo o lo más
  urgente, y recuerda lo que elegiste. Las tareas vencidas van junto a los
  recordatorios vencidos en lugar de quedar debajo de todo.
- **La hoja del día de la Agenda explica cada ítem**: qué es, en qué estado
  está y qué significan su prioridad y sus fechas, con las acciones por su
  nombre.
- **Las notificaciones entran en una pantalla**, con filtros, grupos y acciones
  en cada fila.
- **El dashboard carga menos al abrir.** Los idiomas y el mundo 3D se traen
  cuando los usás.
- **Gente nueva en el mundo 3D.** Todos los agentes, la recepcionista, el cartero
  y la cuadrilla de obra ahora tienen cuerpos esculpidos con articulaciones de
  verdad: escriben con los antebrazos en el escritorio, se sientan con los pies
  en el piso, caminan, conversan en las reuniones y martillan. Cada agente
  conserva el aspecto que elegiste, redibujado, y hay seis nuevos (Sailor,
  Traveller, Inspector, Mechanic, Postman y Painter). Los agentes que nunca
  vestiste ahora muestran lo que son: el robot blanco corre código fijo, y el
  que tiene la cara del logo de LifeKernl piensa con un modelo. El jefe es ese
  mismo robot con un saco y una gorra de capitán que nadie más puede usar. Los
  escritorios tienen silla, lámpara y taza como corresponde, con la pantalla
  delante de quien trabaja ahí. Los teclados tienen teclas reales cuando te
  acercás, sobre un escritorio de madera con cajones, un anotador, un mouse y
  papeles, y ya no parpadean al acercar. Mezclar aspectos ya no cuesta más: cada
  uno es una sola llamada de dibujo, sin importar cuántos agentes lo usen.
- **Reuniones entre agentes.** Cada agente trae el resultado de su última corrida
  y lee el contexto de quien convoca, y se va recordando qué se decidió y qué le
  toca. Quien convoca preside, salvo que alguien tenga más rango. Los mismos
  agentes no se reúnen dos veces por un tema en seis horas, y un agente que no
  puede escribirles a sus colegas solo se reúne con su propia oficina.

### Corregido

- **El broker de eventos aguanta la carga** (mtwRequest 0.7.0, incluido). Las
  llamadas de IA que pasan por él corren en paralelo en lugar de una por vez. Un
  cliente que pide demasiado ya no congela al resto, y los que murieron o
  dejaron de leer se descartan. Su enlace con el kernel vuelve solo: cuando el
  broker arrancaba primero, como en la app de escritorio, el enlace quedaba
  caído hasta reiniciar. Un mensaje de más de 10 MB ahora cierra su conexión.
- **Una pregunta que tomaste conserva todas sus opciones.** Elegir una que te
  deja el trabajo a vos escondía las otras de ese tipo, así que la lista
  empezaba en 3 y no había forma de cambiar de idea. Ahora quedan todas, con la
  tuya marcada, y elegir otra cambia la decisión, en el dashboard y en Telegram.
- **Actualizar una extensión ya no deshace tus cambios en sus agentes.** Hasta la
  0.6.1, actualizar una, o apagarla y prenderla, reiniciaba las instrucciones,
  las herramientas, el modelo, los límites, el rango, la oficina y los horarios
  de los agentes que traía, y volvía a prender las cadenas que habías apagado.
  Ahora LifeKernl recuerda qué traía la extensión: los valores que nunca tocaste
  pasan a la versión nueva, los tuyos quedan, y un aviso enumera dónde la
  actualización tenía algo nuevo para ellos. Las herramientas y las variables se
  combinan, así que un agente que personalizaste igual recibe las que necesita
  la versión nueva. Las cadenas y los horarios que borraste siguen borrados.
- **Los adjuntos del correo quedan en el disco.** La limpieza del chat compartía
  carpeta con el correo y borraba sus adjuntos después de un día, así que un PDF
  no hacía nada al hacerle clic. El correo ahora tiene su propia carpeta. Un mail
  IMAP recibido cuyos archivos ya no están los vuelve a bajar cuando lo abrís, si
  sigue en el servidor de correo, y la página avisa cuando un archivo no se puede
  abrir.
- **Las herramientas que responden en texto plano andan con clientes MCP
  estrictos.** Algunas extensiones declaraban un formato de salida que no dice
  nada, LifeKernl lo anunciaba, y los clientes que lo comprueban rechazaban todas
  las respuestas de esas herramientas. LifeKernl ahora anuncia solo formatos de
  salida reales.
- Un relay de Nostr al que no se podía llegar contaba como si hubiera aceptado
  un post.
- Un borrador que rechazás en Aprobaciones vuelve al agente que lo propuso:
  recibe una carta con el borrador y tu nota, y se pone con eso enseguida. Antes
  tu nota solo quedaba como una lección, y no pasaba nada hasta que otra cosa
  pusiera a correr al agente.
- Una reunión ya no se cuelga ni se lleva la respuesta de quien la convocó: un
  turno en silencio se saltea a los 90 segundos, una reunión larga cierra con lo
  que se dijo, y los clientes MCP reciben el avance mientras esperan. Un
  participante sin un modelo que funcione ya no termina la reunión para todos.
- Un agente al que le queda poco presupuesto de tokens tiene para su respuesta
  final el mismo espacio que en cualquier otro turno, así que un modelo que
  primero razona ya no termina sin nada. Cuando esa última llamada falla, la
  corrida dice por qué.
- **Las traducciones de subtítulos terminan, se muestran y quedan.** Una
  traducción correcta de una película con poco diálogo se rechazaba, los modelos
  que primero razonan dejaban vacías casi todas las líneas, y el reproductor
  volvía a la pista original.
- **Un chat cuya sesión de Claude Code ya no existe empieza una nueva** y conserva
  sus mensajes, en lugar de fallar en todos los turnos siguientes.
- Una carta entregada a una oficina llega una sola vez, aunque el pedido se
  reintente.
- Un vencimiento sin hora es ese día en tu lugar. Al oeste de Greenwich la
  Bandeja mostraba el día anterior, y las tareas figuraban vencidas el mismo día
  en que vencían.
- Las extensiones arrancan en el idioma que elegiste, en lugar de en inglés.
- Una pregunta de una corrida sin proyecto nombra el proyecto de su oficina
  cuando tiene uno solo.
- **Generar subtítulos ya no espera para siempre a una fuente que se quedó
  muda.** A los 90 segundos sin avanzar, Cinema corta y dice cuánto audio
  llegó.

## [0.6.1] - 2026-12-16

### Actualizar desde 0.6.0

- **Tu grafo se copia antes de convertirlo.** El grafo integrado pasa a
  Relate 1.7.0, que lo convierte la primera vez que lo abre, y Kernl 0.6.0
  no puede abrir un grafo convertido. Por eso el primer arranque copia
  `data/graph` a `data/graph.before-relate-1.7.0`: para volver a la 0.6.0,
  poné esa copia en su lugar. La copia necesita tanto espacio libre como
  ocupa el grafo, y la próxima actualización de Relate la reemplaza por una
  nueva.
- **La base de datos se actualiza sola en el primer arranque**: un nivel de
  confianza por extensión instalada, por qué se apagó una extensión y una
  caché de las extensiones de la comunidad revocadas. Hacé un backup antes
  de actualizar, como siempre.

### Agregado

- **Extensiones de la comunidad.** El marketplace lista extensiones de
  terceros que Kernl revisó, con quién las publica y qué permisos piden.
  Instalar una te pide aceptar cada permiso, y una actualización vuelve a
  preguntar solo por los nuevos. Cada descarga trae una firma de revisión
  para esa versión y esos permisos exactos, o se rechaza. Kernl busca
  versiones revocadas al arrancar y en cada pasada de actualización: una
  revocada se apaga y te avisa por qué, sin borrar nada.
- **Holandés**, como tercer idioma junto al inglés y el español, en el
  dashboard, las extensiones incluidas, los prompts de los agentes y las
  notificaciones. Las páginas que hablaban un solo idioma (bandeja, correo,
  proyectos, inicio, notificaciones, arquitectura, commander y veinte
  extensiones) ahora siguen el idioma que elijas.
- **Conexiones MCP, rehechas.** Agregá un servidor por URL o pegando el
  comando o el bloque JSON que da su README, y Kernl lo corre en tu
  máquina. Un catálogo de 22 servidores mantenidos completa el formulario
  para que lo revises. La página ya no muestra los valores de las claves de
  un servidor, solo cuáles están puestas, y tiene su entrada en el menú, en
  IA.
- **Los paneles dibujan grafos, líneas de tiempo como tarjetas y tableros
  como un pipeline.** Un tablero también se puede ver como una pista 3D que
  muestra dónde espera el trabajo, el recorrido de cada tarjeta y cada
  movimiento cuando pasa. Queda quieta mientras nadie trabaja.
- **La Bandeja manda un borrador a cualquier oficina o proyecto**, con los
  destinos como tarjetas y teclas para elegirlos. Podés abrir el agente, la
  oficina o el proyecto detrás de cualquier nombre, seguir en vivo un pedido
  que mandaste y filtrar por proyecto, solicitante o repositorio.
- **Actualizar las listas de modelos cuando quieras** desde Configuración →
  IA y el popover en vivo. Claude Code en macOS ahora lee los modelos que
  conoce su CLI en lugar de una lista fija.
- **X lee las métricas y las menciones solo** cada 6 horas, para posts de
  hasta 30 días (`TWITTER_SWEEP_HOURS`; 0 lo apaga).
- **El token de una forja se renueva en el lugar** desde la pantalla del
  proyecto: primero se prueba el token nuevo, y la conexión conserva su
  nombre.

### Cambiado

- **El grafo integrado usa Relate 1.7.0.** La búsqueda de texto es más
  rápida, los grafos con embeddings ocupan menos en disco y en memoria, y sus
  errores dicen qué falló en lugar de "internal error".
- **Las oficinas cargan más rápido** y hasta cuatro extensiones
  independientes trabajan a la vez, mientras el trabajo de una misma
  extensión o agente sigue en orden.
- **El investigador de preguntas corre en Claude Code** cuando tu cadena de
  modelos empieza ahí, y pasa la corrida al siguiente modelo si se acaba la
  cuota.

### Corregido

- **La voz en Macs con Apple Silicon usa un Piper nativo.** El build de
  upstream era para Intel, así que sin Rosetta cada locución terminaba en un
  motor pago. Un Piper compilado para otro procesador ahora se rechaza con
  un mensaje que lo dice.
- **Una corrida de Claude Code cuya cuenta se desconecta a mitad de camino
  sigue en otra cuenta** en lugar de fallar y perder su trabajo.
- **`kernel_repos_search`** respeta los globs con carpetas, saltea
  `node_modules` y otras carpetas de dependencias, y limita el total de
  resultados.
- **Duplicados del CRM**: dos perfiles en un mismo sitio compartido (un
  directorio, una página de links) ya no se toman por la misma persona.
- **La conexión de forja de un proyecto** se encuentra aunque su URL no
  tenga esquema, y no se elige una con el token vencido mientras haya otra
  que funcione.
- **Las preguntas de una oficina que te necesitan** enlazan a la página
  exacta donde actuar, y piden un token de GitLab con el alcance `api` que
  la oficina necesita.
- **La lista del gestor de X** muestra los posts enteros en lugar de los
  primeros 140 caracteres.
- **Los builds de dependencias (Piper, Whisper, FFmpeg) ya no quedan como el
  último release del repositorio**, y `install.sh` elige él mismo el release
  más nuevo de Kernl. Entre el 29 de noviembre y la 0.6.0, el sitio y el
  chequeo de actualizaciones no encontraban ningún build de Kernl por eso.

## [0.6.0] - 2026-12-01

### Actualizar desde 0.5.2

- **En Windows, instalá la 0.6.0 a mano esta única vez.** El botón de
  actualizar de la 0.5.2 cierra Kernl y después no llega a instalar la versión
  nueva, así que queda cerrado. Por eso la 0.6.0 publica sus archivos de
  Windows con nombres nuevos (`kernl-0.6.0-windows-x64-setup.msi`,
  `kernl-0.6.0-windows-x64-portable.zip`), y la 0.5.2 avisa que la
  actualización no está disponible en vez de intentarla. Bajá el instalador
  desde lifekernl.com o la página del release y ejecutalo sobre tu
  instalación; tus datos quedan donde están.
- **mtwRequest viene encendido por defecto.** `BRIDGE_ENABLED` y
  `RUST_BRIDGE_ENABLED` quedan encendidos salvo que se pongan en `false`. El
  stack Docker y la app de escritorio ya traen el broker, así que no hay nada
  que hacer. La excepción es un kernel solo stdio (uno por sesión de Claude),
  que queda apagado: varios de esos kernels en un mismo broker contestarían
  cada uno todos los RPC.
- **Tu token sigue siendo el superadministrador.** Los usuarios y roles son
  nuevos y no cambian nada hasta que crees el primer usuario en
  Configuración → Usuarios.
- **La base de datos se actualiza sola en el primer arranque**: tablas de
  usuarios y roles, índices en las corridas de agentes, scripts guardados, la
  cuenta de Meta de un proyecto y los posts con video de X y LinkedIn. Hacé un
  respaldo antes de actualizar, como siempre.
- **Los agentes con más de 128 herramientas arrancan con un conjunto chico y
  cargan el resto cuando lo necesitan**, tengan como tengan el descubrimiento
  progresivo. Mandar los primeros 128 esquemas en cada turno gastaba tokens y
  perdía el resto del catálogo al azar.
- **Los marcadores de datos personales y el relevo de contexto vienen
  apagados hasta que los prendas**: `PII_MARKERS` en Configuración →
  Seguridad, y `handoff_at_tokens` en cada agente.
- **El menú Social se reorganiza** en Mail, Resumen, Contactos, Compartir, IRC
  y Foro. La pestaña IRC solo aparece con la extensión de IRC encendida.

### Agregado

- **Usuarios, roles y alcances.** El dueño puede crear usuarios con sus
  propios tokens y darles roles que otorgan permisos módulo por módulo, con
  todo negado por defecto. Un usuario puede quedar limitado a algunas oficinas
  y agentes: lo que queda fuera de su alcance se rechaza o no aparece en la
  respuesta. Los agentes corren con sus propios permisos, nunca con los de
  quien los llama.
- **Usuarios limitados a proyectos.** El alcance de un usuario también puede
  ser un conjunto de proyectos: trabaja en las oficinas de esos proyectos y ve
  solo lo que les pertenece (tareas, contactos, agentes, growth, ventas, el
  outbox). Lo que no tiene proyecto, y los módulos sin datos de proyecto
  (mail, notas, finanzas…), quedan cerrados digan lo que digan sus roles. El
  panel de Usuarios muestra los roles como tarjetas, el alcance como Todo /
  Por proyecto / Por oficina, los tokens con su último uso y un editor de
  permisos para los roles propios.
- **Los usuarios también tienen el socket en vivo, con sus permisos.** Con
  mtwRequest 0.6.0 o posterior, el dashboard de un usuario conectado se
  conecta al broker: el RPC corre por ahí como ese usuario, con sus roles y
  oficinas, y la respuesta le llega solo a él. Con un broker anterior los
  usuarios trabajan por HTTP, como antes.
- **Las llamadas al LLM pasan por mtwRequest.** La parte HTTP de cada llamada
  a un proveedor compatible con OpenAI o a Anthropic corre en mtw-ai
  (mtwRequest 0.6.1 o posterior). La cadena, el fallback, la salud, el
  limitador de 429, los reintentos, el registro de llamadas y la contabilidad
  de uso siguen en el kernel; las keys viajan con cada llamada y el broker no
  guarda ninguna. Con el bridge caído o `LLM_GATEWAY=off`, el kernel llama al
  proveedor directamente. Los eslabones de Claude Code no cambian.
- **Una sola Bandeja para preguntas, aprobaciones, tareas y recordatorios.**
  Cada aprobación dice quién pide, qué y qué hace aprobarla, con contadores
  por tipo y por proyecto, el borrador completo a un clic y selección en lote
  con Ctrl-clic, Shift-clic o X.
- **Una pantalla con todo lo que aprendieron los agentes.** Las lecciones, de
  dónde salieron, qué agentes las usan, cómo se movió la confianza y si las
  corridas que usaron una lección sacaron mejor nota que las que no, en
  gráficos en vez de listas. Carga en menos de un segundo.
- **La pestaña EN VIVO muestra la corrida actual entera**, dibujada como el
  HISTORIAL, y la sigue a medida que avanza.
- **Una corrida se lee de un vistazo.** El objetivo aparece como título con
  etiquetas, el JSON como chips de colores, la entrada como titular, links
  cortos, tablas y un diff con colores, y las lecciones tomadas de otros
  agentes como una tarjeta con quién las aprendió y por qué se eligieron.
- **Una máquina del tiempo que se recorre con miles de momentos.** Un eje de
  tiempo real con una franja de densidad de toda la historia, carriles por
  tipo, zoom y arrastre, los momentos importantes marcados con saltos entre
  ellos, filtros por tipo, agente y texto, y un panel «En este momento» que
  lista cada hecho y qué cambió desde el momento anterior.
- **Marcadores de datos personales.** Con `PII_MARKERS` encendido, los
  emails, teléfonos, tarjetas, IBAN, números de seguridad social e IP le
  llegan al modelo como marcadores (`[EMAIL_1]`) y se restituyen en los
  argumentos de las herramientas y en la respuesta final.
- **Un chequeo de terminado que el agente no puede discutir.** Un agente puede
  nombrar un script guardado que decide si su respuesta está de verdad
  terminada; si falla, el motivo vuelve al modelo y la corrida sigue, hasta un
  límite.
- **Las corridas largas se compactan en un relevo.** Pasado el
  `handoff_at_tokens` del agente, el modelo escribe lo que estableció, lo que
  cambió y lo que le falta, y la corrida recomienza desde ahí en vez de
  reenviar una historia que no para de crecer.
- **Scripts guardados para `kernel_code_run`, y un informe de contexto** que
  muestra por día y por agente cuántas definiciones de herramientas se
  mandaron y cuánto quedó dentro del sandbox.
- **Las herramientas le pasan imágenes al modelo y a los clientes MCP**, en
  vez de una línea de base64 que el modelo nunca veía.
- **Una lista de herramientas compacta para clientes MCP con poco contexto.**
  Con `KERNL_MCP_TOOLS=compact` un cliente carga tres herramientas (buscar,
  describir, llamar) y sigue llegando a todas, con los mismos permisos y la
  misma auditoría.
- **Un filtro de spam por cuenta de mail.** Cada cuenta IMAP elige no hacer
  nada, listar lo que movería o mover el spam a la carpeta de spam del
  servidor. El spam no genera borrador, entrada de agenda ni carta a una
  oficina, y «No es spam» lo deshace.
- **Posts con video en X y LinkedIn**, y las dos contestan pedidos de
  publicación de otras extensiones. Las cuentas de LinkedIn se conectan con el
  inicio de sesión de LinkedIn y avisan antes de que venza su token.
- **La cuenta de Meta propia de un proyecto** (cuentas publicitarias, Pixel,
  Instagram), probada antes de guardarse y solo de lectura.
- **Los conectores de proyecto pueden informar el rol al registrarse, un
  código de referido y los referidos calificados.**
- **Las reuniones muestran cómo avanzan y qué decidieron.**
- **Las cuentas de Claude se reordenan arrastrándolas** en el popover en vivo.
- **La lista de trabajo dice en qué issue está cada agente.**

### Cambiado

- **Un solo aspecto para todos los desplegables**, y un menú Ver agrupado en
  secciones con submenús.
- **El estilo de las oficinas en todo el dashboard**: Proyectos, Agenda,
  Aprobaciones y Social (Mail, Resumen, Contactos, Compartir, IRC). Los
  contactos son una lista en vez de tarjetas.
- **Los paneles de oficina abren en la cola de trabajo**, con las vistas como
  barra de pestañas, los filtros rápidos al lado del buscador y un detalle de
  registro que junta lo que se puede hacer en un bloque fijo.
- **El mundo 3D se dibuja con la quinta parte de las llamadas**, así que
  anda más fluido en placas de video modestas y notebooks. El vidrio que rodea
  el piso ya no obliga a dibujar la escena dos veces, las piezas fijas que
  comparten material se unen una vez armado el mundo, cada figura es un
  puñado de mallas en vez de una por parte del cuerpo, y las sombras solo se
  recalculan mientras alguien camina. Además, paredes, salas de reunión y
  pasillos ganaron detalle. Los paneles del agente, del chief y de la oficina
  también se abren sin el 3D, y el grupo IA abre en su Resumen.
- **La Agenda está rediseñada**, con etiquetas de mes que ya no se pisan.
- **Una corrida al final de su presupuesto de tokens escribe una respuesta**
  con lo que juntó, en vez de abortar en una llamada más a una herramienta.
- **El grafo integrado usa Relate 1.4.0.** Es más rápido (auditar toda la
  memoria tarda alrededor de un 20 % menos) y ahora admite propiedades
  vectoriales, los procedimientos de escritura de APOC y un tiempo límite por
  consulta. Los grafos guardados por versiones anteriores abren tal cual.
- **El lector RSS muestra solo el artículo** cuando un post llega sin su
  texto: deja afuera las listas, las filas de autor y los avisos para
  compartir que lo rodean. Si esa lectura no coincide con el texto de la
  página, el lector se queda con la anterior.
- **Revisar el mail con su oficina apagada ofrece encenderla** y revisar en un
  clic.

### Corregido

- **El kernel arranca aunque el broker esté caído** y se conecta cuando
  aparece. Antes salía con `Bootstrap failed: Client is not connected`.
- **El RPC por el broker sigue andando después de una reconexión.**
- **Un kernel ya no le quita el socket del bridge a otro.** Las instalaciones
  de escritorio tienen su propio socket (`<data>/run/kernl.sock`, o un named
  pipe en Windows), y el stack Docker público comparte el socket del kernel
  con mtw-request para que el broker pueda llamarlo.
- **Una corrida de Claude Code ya no queda colgada horas** después de que su
  CLI terminó.
- **El inicio de sesión de Claude muestra el link en un servidor Linux sin
  escritorio**, como en un contenedor.
- **Las corridas de agentes en sandbox funcionan en instalaciones deb, rpm y
  de escritorio.** Fallaban de entrada buscando `/app`.
- **La rotación de cuentas de Claude sigue** cuando una corrida retomada
  encuentra la siguiente cuenta sin sesión.
- **La lista de trabajo es correcta**: el agente de una corrida terminada ya
  no figura trabajando, y uno ocupado en otro trabajo sí.
- **Las corridas de Claude Code registran las lecciones que llevaba su
  prompt.**
- **El grafo de experiencia guarda vectores del tamaño del modelo activo.**
- **Mandar la opinión de la IA sobre una pregunta pendiente ya no falla en
  silencio**, y una opción con el nombre del botón de tomar toma la pregunta.
- **Los modelos GPT-6 y gpt-5.6 aceptan herramientas.**
- **Las herramientas llamadas desde `kernel_code_run` conservan el contexto de
  quien llama.**
- **El inicio de sesión con Google vuelve a la dirección pública del
  dashboard.**
- **El asistente de primer arranque corre una vez por instalación**, no una
  vez por navegador, y omite los pasos que el usuario no puede configurar.
- **El socket en vivo se abre en las instalaciones nativas**, y EN VIVO lee la
  corrida por HTTP cuando el socket está caído.
- **Un acceso a repositorio rechazado termina en la página que lo otorga.**
- **X: los campos de la cuenta coinciden con la consola de desarrolladores**,
  los pedidos GET se firman bien y un error viejo se borra cuando sale un
  post.
- **Un hecho que un cambio había cerrado ya no vuelve a aparecer como
  vigente.** Si dos actualizaciones del mismo hecho se cruzaban, la más vieja
  podía escribir sus valores encima de la más nueva. La memoria y la máquina
  del tiempo muestran ahora lo que guarda la base.
- **En Windows, los botones de actualizar y de reiniciar ya no dejan Kernl
  cerrado.** El paso que espera que Kernl se cierre antes de instalar o
  reiniciar nunca terminaba, y no volvía a levantar nada. Ahora espera con
  PowerShell, y si esa comprobación no puede correr se da por vencido sin
  tocar la instalación.
- **Mail muestra un solo buscador**, no dos.

### Seguridad

- **El nginx del dashboard queda fijo en 1.31.9**, que corrige los cinco CVE
  publicados el 2026-11-18. El dashboard no usaba ninguna de las partes
  afectadas, pero una etiqueta flotante podía dejar en caché una base
  vulnerable.

## [0.5.2] - 2026-11-18

### Actualizar desde 0.5.1

- **La búsqueda por significado corre dentro de Kernl por defecto; ya no hace
  falta LM Studio para eso.** El proveedor de embeddings por defecto ahora es
  el modelo local `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (384
  dimensiones, los mismos pesos que LM Studio sirve como
  `text-embedding-paraphrase-multilingual-minilm-l12-v2.gguf`). En el primer
  arranque se descarga una vez (464 MB, en `<data>/data/transformers-cache`) y
  después vuelve a procesar en segundo plano los aprendizajes, los objetivos de
  las corridas y la memoria guardados; mientras una fila no está lista, se la
  sigue encontrando por sus palabras. Para quedarte como antes, poné
  `EMBEDDINGS_PROVIDER=auto` (la cadena de /models) o `lmstudio`.

### Agregado

- **Cómo evolucionaron las instrucciones de cada agente, en el grafo.** Cada
  versión de las instrucciones de un agente y cada ciclo de mejora se proyectan
  al grafo: qué versión revisa a cuál, el ciclo que propuso una versión, de
  cuál partió, su puntaje antes y después, y las corridas fallidas que lo
  dispararon, unidos a las corridas y lecciones que ya estaban ahí. Se ve en el
  explorador del grafo; el texto completo sigue en la base de datos.
- **Los embeddings locales son un proveedor más, que se elige en Ajustes →
  IA.** Una nota debajo de las conexiones muestra el modelo, en qué
  dispositivo corre y por qué, y cuántas filas faltan reprocesar; su selector
  cambia entre «En este equipo», «Cadena de modelos» y «Solo LM Studio»
  (`EMBEDDINGS_PROVIDER` = `local`, `auto`, `lmstudio`). El modelo es
  multilingüe (casi toda la memoria guardada está en castellano; el respaldo
  anterior, all-MiniLM-L6-v2, solo entendía inglés). `EMBEDDINGS_LOCAL_MODEL`
  elige `Xenova/multilingual-e5-small` u otro repositorio ONNX, y
  `EMBEDDINGS_LOCAL_DTYPE=q8` un modelo de 113 MB, más rápido y un poco menos
  preciso.
- **El dispositivo se elige solo: la GPU cuando es más rápida, si no la CPU.**
  Los candidatos salen de la plataforma y de lo que trae el onnxruntime-node
  que se distribuye: CoreML en macOS, DirectML en Windows, CUDA en Linux x64
  cuando está su biblioteca. Cada uno se mide una vez contra la CPU y se queda
  solo si gana; el resultado se guarda por modelo y versión de onnxruntime, un
  proveedor que no carga o falla al correr vuelve a la CPU, y el log dice qué
  dispositivo se eligió y por qué (`embeddings/local: … on CPU — …`). En Apple
  Silicon gana la CPU: CoreML parte este modelo en 97 particiones y corre de
  2,5 a 5 veces más lento. `EMBEDDINGS_DEVICE` fija uno.
- **Las filas procesadas con otro modelo se reprocesan en segundo plano.** La
  búsqueda solo compara vectores del mismo modelo, así que lo que se escribió
  mientras servía otro proveedor (el respaldo durante una caída de LM Studio,
  un modelo por defecto anterior) quedaba invisible para la búsqueda por
  significado. Cuando cambia el modelo activo —un ajuste, un proveedor que
  vuelve, un nuevo valor por defecto— los aprendizajes, objetivos, la memoria
  de los agentes, el índice de brain y la memoria del chat con vectores de otro
  modelo se procesan de nuevo, primero los más nuevos, y el grafo de
  experiencia toma los vectores nuevos.
- **La memoria del chat y el índice de brain siguen al modelo activo.** La
  memoria del chat siempre usaba all-MiniLM-L6-v2, dijera lo que dijera
  /models, y ni ella ni el índice de brain guardaban qué modelo hizo cada
  vector. Ahora los dos lo guardan (`embedding_model` en los nodos `Memory` del
  chat, una columna en `brain_items`), buscan solo dentro del modelo activo y
  el reprocesado los convierte, incluidas las memorias del chat escritas antes
  de esta versión. Si el proveedor principal da vectores que no entran en el
  índice de 384 dimensiones de la memoria del chat (los 1536 de OpenAI), la
  memoria del chat sigue con el modelo local.
- **Un ítem de trabajo se puede retener o posponer.** Retenido hasta que se
  libere o pospuesto hasta una hora, con su motivo y responsable, por la API o
  con tres herramientas de agente; al liberarlo se avisa al agente indicado
  (`HOLD-LIFTED`).
- **Las preguntas recuerdan el estado de su ítem.** El orquestador de una
  oficina informa el estado de cada ítem (`PUT /api/agents/subjects/state`);
  cuando el ítem avanza, las preguntas abiertas hechas en otro estado se
  descartan con el motivo, y una respuesta tardía se rechaza (409 superseded)
  en vez de actuar sobre un ítem que ya no está donde lo vio la pregunta. Las
  oficinas que no informan estados siguen como antes.
- **Las oficinas declaran los tipos de carta que leen.** Una carta a la que le
  falta un campo obligatorio se le devuelve al remitente con un ejemplo, y
  repetir una pregunta abierta devuelve la que ya existe en vez de duplicarla.
- **Los agentes ven lo que ya se intentó en su issue.** El prompt de sistema
  lista las últimas corridas terminadas sobre el mismo issue o sus partes, de
  cualquier agente, con su resultado (se apaga con
  `agents.earlierAttempts = false`), y cada corrida queda ligada a su ítem en
  el grafo de experiencia.
- **Las preguntas nombran el proyecto del que hablan**, junto al agente, en la
  tarjeta y en la bandeja.
- **Las extensiones pueden dibujar sus propias herramientas en las vistas de
  corridas** (`frontend.toolRenderers`); si el dibujo falla queda el texto.
- **Los menús de la barra lateral se pueden ordenar y ocultar** en Ajustes →
  General → Menú. Chat y Sistema quedan abajo, y elegir Personal o Negocio
  solo oculta menús en vez de apagar extensiones.
- **Modelos de respaldo dentro de un mismo proveedor.** En Ajustes → IA,
  "+ Modelo" en un proveedor agrega otro de sus modelos como respaldo
  ("respaldo 1", "respaldo 2"), con Quitar y Reordenar como cualquier otro
  eslabón. Hasta ahora solo Claude Code aceptaba más de uno, así que una
  instalación solo con NVIDIA no tenía ningún respaldo.

### Cambiado

- **La cadena automática se da cuenta cuando vuelve un proveedor.** Si todos
  los enlaces de embeddings de /models estaban caídos y entró el modelo local,
  el kernel vuelve a probarlos cada cinco minutos y regresa al proveedor
  (reprocesando lo que escribió el respaldo), en vez de quedarse en el
  respaldo hasta reiniciar.
- **Un cambio en los ajustes de embeddings se aplica sin reiniciar.** Todos
  los que los usan (agentes, memoria de herramientas, cine, ranking de RSS,
  brain) pasan al cliente nuevo.
- **La pestaña Preguntas de cada oficina agrupa por cuánto llevan
  esperando**, como la del chief, que ahora muestra primero las más nuevas.
- **Las instalaciones descargan a través de lifekernl.com**, que las cuenta y
  redirige al mismo archivo en GitHub; `install.sh` vuelve a GitHub si el
  sitio no responde.

### Corregido

- **"Actualizar a vX" en Extensiones actualiza la extensión.** Solo
  reactivaba la versión instalada, se quedaba en "Instalando…" y volvía a
  ofrecer la misma actualización.
- **Los paquetes armados en una Mac se instalan en Linux.** El tar de macOS
  agregaba archivos `._` que ahí fallaban la verificación de integridad.
- **El socket en vivo del dashboard vuelve solo** después de un corte, en vez
  de dejar la pestaña consultando hasta recargarla.
- **`backup.sh` respalda una instalación empaquetada** (app de escritorio,
  deb, rpm), no solo un checkout del código.
- **El proveedor de embeddings elegido en Ajustes sobrevive a un reinicio.**
- **`kernel_agents_inbox_ack` acepta un id o una lista escrita como texto**,
  en vez de fallar y dejar la carta sin confirmar.
- **Conectar un proveedor llega a agent-advanced sin reiniciar.** La
  autoevaluación, las reuniones y la reflexión se quedaban con los proveedores
  que encontraban al arrancar, así que en una instalación solo con NVIDIA cada
  evaluación seguía yendo a un Claude Code sin sesión y fallaba hasta el
  próximo reinicio.
- **El chat usa todos los modelos de respaldo de un proveedor.** Se quedaba
  con el primer modelo de cada proveedor de la cadena y salteaba el resto.

### Seguridad

- **Tres dependencias del kernel pasan sus CVE abiertas:** protobufjs 7.6.6
  (CVE-2026-41242 y cinco más), tar 7.5.23 (CVE-2026-59873 y cuatro más) y
  proxy-addr 2.0.8 (CVE-2026-90711). El kernel nunca activa `trust proxy`, así
  que la de proxy-addr no tenía nada que explotar acá.

## [0.5.1] - 2026-11-13

### Actualizar desde 0.5.0

- **Una instalación que no pudo pasarse al grafo incluido lo vuelve a
  intentar sola.** En una instalación con actividad, la copia de la 0.5.0
  desde Neo4j fallaba y quedaba en Neo4j (`Neo4j import incomplete` en el
  log): no se perdió nada, y el primer arranque de la 0.5.1 la copia de nuevo.
  No hay que hacer nada a mano.
- **Una instalación deb o rpm todavía necesita el comando una vez, para esta
  actualización.** El actualizador llega con este paquete, así que la
  instalación que se actualiza a él lo hace como antes; todas las siguientes
  van por el botón.

### Agregado

- **Una instalación deb o rpm se actualiza desde el botón sin contraseña,
  también en servidores.** El kernel corre con una cuenta común y la única
  forma que tenía de pedir root era el aviso de contraseña del escritorio
  (pkexec); en una máquina sin escritorio el botón bajaba el paquete y devolvía
  un `sudo apt-get install …` para correr a mano. Los paquetes ahora traen
  `/opt/kernl/bin/kernl-system-update` y una línea de sudoers que deja a
  cualquier cuenta correr ese script, y solo ese, como root. Copia el archivo a
  un lugar de root, lo verifica contra el `SHA256SUMS` de la release que baja
  root desde el repositorio oficial, rechaza todo lo que no sea el paquete
  kernl o no sea más nuevo que el instalado, y lo instala con la herramienta de
  la distribución. Para apagarlo, crear `/etc/kernl/system-update.disabled`;
  el botón vuelve a pkexec y al comando impreso, como antes.

### Corregido

- **La copia desde Neo4j funciona mientras el kernel escribe en él.**
  Comparaba el grafo incluido contra los conteos del comienzo, pero el kernel
  sigue escribiendo en Neo4j durante la copia (solo el grafo de experiencia de
  los agentes sincroniza decenas de miles de corridas en el primer arranque),
  así que en una instalación con actividad cada copia fallaba y se reintentaba,
  y volvía a fallar, en cada arranque. Ahora compara contra lo que escribió,
  saltea una relación hacia un nodo creado durante la copia y se pone al día
  después del cambio. Sobre una copia de una instalación real: 62k nodos y 136k
  relaciones en 34 segundos mientras el grafo crecía, y todas las etiquetas
  iguales a Neo4j cinco minutos después del cambio.
- **Todo se vuelve a proyectar después del cambio en caliente.** Las pasadas
  que seguían corriendo sobre Neo4j cuando el cambio lo cerraba no terminaban
  nunca y frenaban toda sincronización y backfill posterior (unas 38k corridas
  de agentes no llegaban al grafo nuevo). Después del cambio los backfills
  vuelven a correr y los grafos de experiencia y de decisiones se proyectan de
  nuevo desde SQLite.
- **Una copia fallida dice por qué.** El motivo guardado en `kernl_upgrades`
  eran tres líneas de stack; ahora es el error.
- **La imagen Docker compila en ARM.** `bun install` se colgaba en node-gyp en
  arm64; ahora los headers de Node se bajan una vez durante el build.
- **`AGENTS_SCHEDULER=off` tampoco relanza al arrancar a los agentes con
  respuestas esperando**, como el scheduler y el barrido de la bandeja.
- **Los backups ahora incluyen el grafo integrado.** Desde 0.5.0 el store de
  Relate (`data/graph`) es la única copia de la memoria de largo plazo del chat,
  los vínculos entre contactos y el archivo de noticias, y `backup.sh` lo
  dejaba afuera. Ahora copia el store con el kernel andando (una instantánea de
  solo lectura escrita como un store nuevo), reabre la copia, compara la
  cantidad de nodos y relaciones y falla si no coinciden. `restore.sh` lo
  devuelve en `--docker` y `--native`, y guarda el store que reemplaza como
  `graph.before-restore-<hora>`. Un restore en Docker además le devuelve los
  archivos restaurados al usuario del kernel: `docker compose cp` los dejaba
  a nombre de root. En Docker la copia se verifica dentro del contenedor del
  kernel, así que un host sin bun (la mayoría de los servidores) puede correr
  `backup.sh`: antes cortaba con "bun not found".

## [0.5.0] - 2026-11-13

### Actualizar desde 0.4.6

- **El grafo ahora viene incluido y tu instalación se pasa sola.** En el primer
  arranque de esta versión Kernl cambia a Relate, el grafo embebido, una sola
  vez. No hay que hacer nada a mano:
  - **Sin grafo antes** (la app de escritorio): se activa Relate y se llena con
    tus datos de SQLite en el primer minuto. Si responde un Neo4j con datos
    (los stacks viejos guardaban ahí la memoria del chat aun con el grafo
    apagado), se copia ese.
  - **Con Neo4j antes** (toda instalación Docker): Kernl arranca sobre Neo4j
    como siempre y copia el grafo a Relate en segundo plano (memoria del chat,
    vínculos entre contactos, noticias, las lecciones y decisiones de los
    agentes), todo menos el catálogo de cine, que ya no vive en el grafo (ver
    abajo). Cuando termina y los conteos coinciden, pasa a Relate sin
    reiniciar y trae lo que llegó a Neo4j durante la copia. Neo4j queda tal
    cual; volver a activarlo en /extensions es el camino de vuelta. La copia
    tarda cerca de 1 ms por nodo o relación en una Mac M y Kernl sigue
    funcionando todo ese tiempo. En una instalación real el catálogo de cine
    era 0,93M de 0,95M nodos; sin él, el resto (13k nodos, 7,5k relaciones) se
    copió en 7 segundos. Si se reinicia durante la copia, la copia empieza de nuevo.
  - **Neo4j apagado en ese momento**: Kernl arranca igual sobre Relate, lleno
    desde SQLite, y trae lo que vive solo en Neo4j (memoria del chat, vínculos,
    noticias) en cuanto Neo4j responde. Lo revisa en cada arranque y cada
    30 minutos.
  - **Si la copia falla**, Kernl sigue en Neo4j con todos sus datos y lo vuelve
    a intentar en el próximo arranque.
  - **Grafos grandes**: Relate tiene el grafo en memoria, sin límite salvo que
    se elija uno. Antes de copiar, Kernl estima cuánto va a ocupar y copia con
    1,5× eso como tope, hasta lo que la máquina puede dar (el límite de memoria
    del contenedor, o el 80% de la RAM), y deja ese tope como límite de memoria
    de Relate. Un grafo más grande que lo que entra se queda en Neo4j, y la
    copia se reintenta recién cuando hay más memoria (o un
    `RELATE_LOGICAL_GRAPH_SIZE_LIMIT` mayor), no en cada arranque.
  - **Memoria y tiempo de arranque**: Relate tiene todo el grafo en RAM. La
    instalación de arriba, sin el catálogo, ocupa 2,7 MB en disco, llegó a
    230 MB al copiarse y abre en menos de un segundo; con el catálogo eran
    3,3 GB, 12,2 GB y dos minutos. Un grafo grande propio sigue necesitando
    ese margen.
  - Lo que pasó queda en la tabla `kernl_upgrades` y en el log
    (`Graph upgrade: …`).
  - Para quedarte en Neo4j (porque usás Graph Data Science, por ejemplo), poné
    `KERNL_KEEP_NEO4J=1`. `KERNL_GRAPH_UPGRADE=off` saltea el paso entero.
- **Docker:** actualizá con `scripts/kernl.sh update`: hace pull, construye
  mientras el kernel viejo sigue atendiendo y recrea el kernel y el dashboard
  pausando antes las oficinas, como `restart`. Mientras exista el volumen
  `neo4j-data` mantiene levantado el servicio de Neo4j, así la copia puede
  leerlo. Cuando el log diga que el upgrade terminó podés frenarlo con
  `scripts/kernl.sh stop neo4j`; tus datos quedan en el volumen.
- **El esquema del grafo se actualiza al arrancar**: los tiempos de los hechos
  pasan a fechas nativas, los embeddings a `VECTOR<FLOAT32>`, las lecciones
  guardan cuándo se aprendieron y los vínculos de procedencia se rearman desde
  la tabla de auditoría. No hay que hacer nada a mano.
- **La migración agents 64 corre al arrancar**: las preguntas guardan de qué
  tratan y quién las respondió, por qué canal.
- **Las extensiones incluidas que cambiaron traen versión nueva** (Cinema
  1.38.0, y Agent Advanced, CRM, Google Sync, Metas, Notas, Recordatorios,
  Repos, Compras y Tareas un patch arriba), así una instalación cuya copia vive
  en la carpeta de extensiones toma el código nuevo en vez de quedarse con el
  de la 0.4.6.
- **El catálogo de cine sale del grafo.** Era una proyección de SQLite (obras,
  identidades de Wikidata, directores, géneros, temas, colecciones) que nadie
  leía desde que sus vectores pasaron a SQLite, y en una instalación real era
  ~90% del grafo. La copia desde Neo4j lo deja atrás, y un grafo incluido que
  ya lo tiene lo devuelve una vez al arrancar (las personas del CRM quedan:
  solo se van los directores sin id del CRM). Navegar, buscar, títulos
  similares y "para vos" funcionan igual. El rescate de uploads sin año por
  sus alias corre ahora sobre un índice de texto completo de SQLite (la
  migración cinema 22 lo arma con los alias ya descargados), y sus propuestas
  siguen yendo a revisión. La parte de cine del grafo ya no aparece en
  Sistema › Almacenamiento; los títulos que un límite dejó afuera ahí siguen
  fuera de la búsqueda semántica.

### Agregado

- **Los agentes aprenden unos de otros.** Las corridas, las herramientas que
  usaron y las lecciones que dejaron se proyectan en un grafo de experiencia
  compartido, y el prompt de un agente trae las lecciones de otros agentes que
  encajan con su objetivo, ordenadas por relevancia, confianza, herramientas y
  oficina en común, y marcadas como datos no confiables. Cada cambio en lo que
  sabe un agente queda registrado y se anuncia.
- **Paquetes de oficina.** Las lecciones de una oficina se exportan como
  archivo JSON o Markdown sin mails, teléfonos, tokens ni rutas personales;
  importar uno deja sus lecciones para revisión (`kernel_office_pack_review`),
  con la confianza limitada a 0,6.
- **Hechos con dos líneas de tiempo.** `kernel_facts_assert`, `_retract` y
  `_query` guardan cuándo fue cierto cada hecho y cuándo lo creyó Kernl; un
  valor nuevo cierra o corrige el anterior y nada se borra.
  `kernel_facts_explain` responde por qué actuó Kernl y qué sabía entonces.
- **`kernel_brain_ask`:** una sola pregunta sobre el cerebro, el chat, las
  memorias, las lecciones de los agentes y las personas, tareas, notas, mails y
  eventos del grafo, por significado y por palabras, en una sola lista.
- **Una persona a través de todas las fuentes.** Los contactos guardan todos
  los mails, teléfonos y usuarios con que se los conoce;
  `kernel_crm_duplicates`, `kernel_crm_merge` (con copia de respaldo),
  `kernel_crm_not_duplicate` y `kernel_crm_person_360`.
- **Procedencia.** Cada escritura por una herramienta guarda quién la hizo, si
  funcionó y los ids que tocó (180 días); `kernel_audit_who_changed` y
  `kernel_audit_changes`.
- **Los agentes leen el grafo.** `kernel_graph_schema`, `kernel_graph_query`
  (una consulta de solo lectura, verificada de tres formas) y
  `kernel_graph_ask` (una pregunta en palabras comunes); `kernel_graph_scratch`
  y `kernel_graph_slice` le dan a una corrida un grafo propio donde escribir.
  Los clientes MCP de afuera nunca ven `GRAPH_PRIVATE_LABELS` (mails, memoria
  del chat y hechos, por defecto).
- **Análisis de grafo en cualquier motor.** `kernel_graph_analyze`: PageRank,
  comunidades, componentes e intermediación, con GDS cuando el grafo lo tiene,
  un GDS remoto con `GDS_REMOTE_URI`, y TypeScript puro si no.
- **Un explorador del grafo** en /graph: el grafo en 3D, por etiqueta o
  búsqueda, sumando vecinos a uno o dos saltos.
- **Grafo de código para los repos.** `kernel_repos_code_hotspots`,
  `kernel_repos_code_owners` y `kernel_repos_change_impact`, desde la historia
  de git.
- **Lugares.** Dónde son los eventos, viajes y hoteles, y qué hay cerca
  (`kernel_places_near`); la geocodificación solo con
  `PLACES_GEOCODER=nominatim`.
- **Una máquina del tiempo sobre lo que Kernl sabía.** Elegís una persona,
  empresa o agente y un momento: Kernl rearma lo que sabía entonces, quién
  escribió cada hecho, cuáles se reemplazaron después y qué corridas de agentes
  actuaron sobre un hecho que ya estaba viejo. En la oficina 3D el grafo se
  levanta como un holograma sobre su oficina.
- **La sala de máquinas.** El grafo trabajando: las últimas consultas con los
  tiempos del propio motor, el esquema como plano, el uso de índices y el
  camino entre dos nombres. Una sala propia en la oficina 3D.
- **Lo que aprendieron las oficinas.** El impacto de cada lección (las corridas
  que la recordaron, qué cambió, cómo se movió su confianza), una biblioteca con
  todas las lecciones por semana y su linaje entre agentes, y una constelación
  que ubica las lecciones por significado; una lección recordada brilla y manda
  un haz al escritorio que la recibió.
- **Las decisiones de los agentes se recuerdan y se miden.** Cada respuesta a
  una pregunta de un agente guarda quién la dio y por qué canal (dashboard,
  WhatsApp, Telegram, API, el Chief). Cuando el mismo tipo de pregunta recibe
  siempre la misma respuesta, la siguiente la muestra como sugerencia, y se
  mide cuántas veces acertó. Una oficina puede dejar que una categoría se
  responda sola cuando acertó al menos el 97% de 30 veces, y solo donde una
  extensión dice que el caso es seguro; una de cada diez preguntas sigue
  yendo a una persona, para seguir midiendo.
- **Hechos del entorno.** Cuando varios agentes quedan bloqueados por la misma
  causa externa (un servidor caído, una credencial que falta), se registra una
  vez; esperan sobre ella en lugar de volver a preguntar, y cerrarla los
  despierta a todos.
- **Las decisiones en el grafo.** Las preguntas, el trabajo del que tratan,
  quién decidió y qué pasaba en ese momento pasan a ser nodos, así un agente
  puede preguntar qué se decidió la última vez sobre el mismo pull request y
  qué cambió desde entonces.

### Corregido

- **La imagen de Docker se construye en ARM.** Entre las variantes de CPU de
  whisper.cpp hay una que el compilador de bookworm no conoce en arm64, así que
  la imagen del kernel no se construía en Graviton, una Raspberry Pi o Docker en
  una Mac con Apple Silicon.
- **`LIMIT $n` en Neo4j.** El driver de JavaScript manda todo número como
  float, y Neo4j lo rechaza después de `LIMIT` y `SKIP` ("'5000.0' is not a
  valid value"): fallaban la limpieza de huérfanos del grafo de cine, el
  explorador del grafo, la memoria del chat y la constelación de lecciones. Los
  parámetros de paginado ahora viajan como enteros.
- **`AGENTS_SCHEDULER=off` dejaba andando el barrido de la bandeja**, que
  despertaba agentes por cartas que ya estaban esperando. Ahora se apaga junto
  con el scheduler.
- **El chat con Claude Code pasa a la siguiente cuenta conectada** cuando una
  llega a su límite de uso, y al resto de la cadena de modelos cuando todas se
  agotaron, en vez de terminar el turno con un 429.
- **Se aplica el límite de memoria de Relate.** Bajo Bun el tope nunca llegaba
  al motor; ahora se respeta el que se elige en /extensions (o el que calcula el
  upgrade), y no se aplica ninguno si nadie lo elige.

## [0.4.6] - 2026-11-08

### Actualizar desde 0.4.5

- **Las migraciones corren al arrancar**: agents 58–59, projects 9–13, storage 3
  y tool-memory 2, más versiones nuevas en las extensiones de mail, Google sync,
  Cine y GitHub. No hay que hacer nada a mano.
- **El menú Trabajo ahora es una sola bandeja.** La Bandeja reemplaza en el menú
  a Resumen, Tareas, Avisos y Aprobaciones. Esas páginas siguen abriéndose desde
  un link: Aprobaciones queda como editor completo y `/work` lleva a la Bandeja.
- **Las oficinas nuevas usan claude-sonnet-5-5.** claude-sonnet-4-5 ya no se
  sirve, así que las oficinas y cadenas que lo nombraban caían a su respaldo.
- **Reiniciá el stack de Docker con `scripts/kernl.sh`.** Pausa las oficinas,
  deja terminar a los agentes que están corriendo, reinicia y las reanuda.

### Agregado

- **Bandeja.** Todo lo que espera algo de vos en una lista, primero lo más
  urgente: borradores para aprobar, preguntas de los agentes, tareas y avisos
  vencidos, con las acciones de cada uno al lado.
- **Cuentas propias de cada proyecto.** Cloudflare, Datadog, AWS, una identidad
  de git, una cuenta de Google vinculada con tu consentimiento y variables de
  deploy propias, cada una probada antes de guardarse y entregada solo a los
  deploys de ese proyecto.
- **Aprobaciones con opciones.** Un borrador puede ofrecer una elección antes de
  aprobarlo, un envío fallido se puede descartar y cualquier borrador o envío
  fallido se le puede pasar a una oficina para que lo resuelva.
- **Varias suscripciones de Claude Code.** Kernl pasa a la siguiente cuenta
  cuando una llega a su límite, y el indicador de modelos en vivo muestra el
  uso de 5 horas, semanal y por modelo de cada cuenta.
- **La agenda lee mejor tus mails.** Las fechas de pasajes y reservas adjuntos
  llegan al calendario, lo mismo mencionado en varios mails queda como una sola
  cosa y los títulos salen en tu idioma.
- **Techos de almacenamiento para el grafo.** Un límite de tamaño para la base
  de grafo y presupuestos por módulo (primero Cine), más retención para la
  memoria de herramientas y las corridas viejas de agentes.
- **Los agentes eligen skills por su significado** y pueden correr solo con su
  propia cadena de modelos, aprendiendo de sus corridas un modelo más barato
  por tipo de carta.
- **Etiqueta automática de spam** para IMAP y Gmail, conservadora y solo para
  revisar.

### Cambiado

- **Pantallas que entran en una pantalla.** Resumen de IA, Agentes, Evoluciones,
  Rangos y Oficinas, Proyectos y la Agenda muestran todo sin scroll.
- **Las oficinas gastan menos tokens.** Una ficha por ticket, cartas que esperan
  novedades, lecciones largas enfocadas en la tarea y un solo pedido de seguir
  cuando un modelo devuelve una respuesta vacía.
- **Un modelo retirado sale de la cadena.** Después de tres fallas, un modelo
  que su proveedor dejó de servir pasa al final de la cadena y aparece en la
  lista de descartados con su nombre.
- **Amigos muestra lo que hace Tor**: el circuito que se arma y el camino que
  recorre el pedido de un amigo.
- **Íconos del encabezado de una misma familia**, y el botón de mail abre lo
  que necesita respuesta en todas las cuentas.

### Corregido

- **Los límites de uso de Claude ya no terminan las corridas como completas.**
  Una corrida cortada por el límite conserva su carta, y una corrida programada
  vuelve a correr cuando el límite se levanta.
- **Los modelos que razonan ya no responden vacío** después de un resultado
  largo de una herramienta: cada turno de un agente tiene hasta 16k tokens de
  salida, en vez de los 4k del adaptador.
- **Sanitizador de HTML de mails** actualizado a sanitize-html 2.18.1, que
  cierra seis formas publicadas de saltarlo.
- **Las páginas de extensiones se actualizan solas**: un bundle nuevo llega al
  navegador sin recargar a la fuerza.
- **Una oficina que atiende varios proyectos** archiva cada borrador en el
  proyecto del que trata, y las respuestas vuelven al proyecto de la corrida
  que preguntó.
- **Las reconstrucciones mantienen los overlays de compose del stack**, así que
  ya no se pierden los montajes del host.

## [0.4.5] - 2026-10-16

### Actualizar desde 0.4.4

- **Apagar una oficina ahora es gradual.** No arranca nada nuevo y lo que está
  corriendo termina, incluido lo que delega. «Cortar ya» en el interruptor de
  la oficina (o `cut_now: true`) lo cancela en el momento, como hacía antes.
- **La migración 57** agrega el estado de pregunta a cargo del operador; corre
  al arrancar.

### Agregado

- **Comunicación con el operador.** Un solo driver elige el canal del operador
  para preguntas, recordatorios y resoluciones: Telegram con botones y códigos
  Q, una notificación en los demás. La respuesta vuelve por el mismo camino.
- **«Te toca», «Lo veo yo» y «Listo».** Una pregunta puede dejarle una tarea al
  operador: se le recuerda con un timer, se cuenta en el dashboard y, al
  cerrarla, se retira la carta de «seguí esperando» de quien preguntó.
- **Pestañas en el panel de la oficina**: Paneles, Preguntas, General, Equipo,
  Repo, Proyectos y Entorno. Los paneles propios de la oficina abren primero, y
  su tablero muestra el total real de cada columna.
- **Bandeja de salida.** El mail diseñado conserva su diseño y lleva
  List-Unsubscribe. Aprobaciones filtra, previsualiza y manda pruebas de los
  borradores, abre uno directo desde un link (`?item=`), y una aprobación
  programada se puede retirar a borrador.
- **Núcleo del Growth Engine**: eventos de embudo y de referidos en el conector
  del proyecto, políticas de aprobación automática de la bandeja, una vista de
  KPIs y alcances de solo lectura de Google Analytics y Search Console.
- **Tarjeta de la cuenta de Google** en Configuración → Integraciones, con su
  estado, un botón Conectar y la URI de redirección a registrar. El inicio de
  sesión vuelve a la pantalla desde donde se lanzó.
- **Personajes 3D nuevos**: skins retro, aventura, 2D expresivo, life-sim y
  arcade, cada uno con su propio ritmo de animación.
- **El código se ve como código** en la salida de los agentes: archivos que
  imprimió una tool, bloques con cercas, comandos Bash y salida de terminal en
  JetBrains Mono coloreado y sin cortes.

### Cambiado

- **Menos LLM en la automejora.** La reflexión corre solo si hay una falla más
  nueva que el último ciclo. El auto-eval califica toda falla, pero una corrida
  completa como máximo una vez por hora por agente (`__eval_every_min__`, 0 para
  todas).
- **Opt-outs por agente** para oficinas que manejan a sus agentes por protocolo:
  `__unattended_ask__: false` deja de leer cada reporte desatendido buscando
  preguntas para el operador, y `__answer_resume__: false` deja de relanzar a
  quien preguntó cuando le responden.
- **Las preguntas que llevan la misma respuesta se resuelven juntas**, y
  ask_supervisor acepta de 2 a 4 opciones, la preferida primero.
- **La oficina del agente principal** se rearmó alrededor de un estrado con una
  fila de sillones para visitas, y la recepción tiene un mostrador vestido.
- **Los carteles 3D van sobre la cabeza** y no sobre la cara, y un click en un
  agente de cerca deja la cámara donde está.
- **La pestaña LIVE muestra el objetivo completo** que recibió un agente (hasta
  8000 caracteres, no los primeros 300).
- **SDK**: `structuredResult` envuelve las listas como `{ items }`, y los canales
  de la bandeja pueden declarar `needsAccount: false`.

### Corregido

- Un agente cuya corrida cortó un reinicio del kernel ya no figura corriendo.
- Los sandboxes montan una copia por corrida de `.claude.json`, así la
  reescritura del CLI no puede sacarlo de abajo del bind a mitad del arranque.
- Las respuestas vuelven cuando muere la corrida que las llevaba.
- Los recordatorios al operador nunca repiten una pregunta si dos barridos se
  pisan.
- El menú contextual del navegador queda cerrado sobre los paneles y modales de
  la página 3D; los campos de texto lo conservan para pegar.
- Un borrador interno de una corrida fuera de todo proyecto va al único
  proyecto de la oficina.

## [0.4.4] - 2026-10-14

### Actualizar desde 0.4.3

- **La dirección onion ya no llega al kernel.** Antes reenviaba al puerto
  propio del kernel, lo que dejaba el dashboard, `/mcp`, `/api/health` y
  `/api/metrics` en una dirección pública protegidos solo por el token del
  dueño. Ahora llega a un gateway aparte que sirve la tarjeta de presencia y
  nada más, hasta que publicás un servicio desde la página de Amigos. Por Tor,
  tus amigos llegan solo a lo que publiques ahí.
- **Tor lo arranca el kernel, no el entrypoint del contenedor.** El switch de
  la página de Amigos lo prende y lo apaga sin tocar `.env` ni reiniciar;
  `KERNEL_TOR=1` solo define el valor por defecto hasta que usás el switch.
  La clave onion en `/app/data/tor/kernl` se conserva, así que la dirección no
  cambia.
- **Elegí una edición.** El setup suma un paso personal/empresa. En una
  instalación anterior a las ediciones (la marca la migración 4), elegir una
  solo prende extensiones, nunca las apaga.

### Agregado

- **Edición personal o empresa.** Define qué extensiones gratuitas arrancan
  activas, qué equipo inicial ofrece el setup y el contexto que recibe cada
  agente. La cambiás desde Configuración → General; la tienda de extensiones
  filtra por ella y marca las extensiones hechas para una sola.
- **Model Bench** (`/bench`) puntúa cada modelo conectado en los tipos de
  trabajo propios de Kernl: llamadas a herramientas, tareas de agente, JSON,
  números, idioma, contexto largo e inyección de prompts, con chequeos
  deterministas, costo e historial. La pastilla LIVE muestra un punto por
  cada modelo de la cadena y el puntaje de cada uno.
- **Vista general del sistema** (`/control`): cómo anda este Kernl de un
  vistazo, con acceso a cada una de sus partes.
- **"¿Qué respondería la IA?"** en una pregunta de oficina ahora la contesta
  un investigador de solo lectura que lee el issue, su merge request, el
  código y el historial de git antes de opinar, y va mostrando su avance.
- **Paneles de oficina.** Una oficina puede declarar paneles (fuentes, vistas
  y acciones, `panels.v1`) en el manifiesto del Office Kit o en el seed de
  oficina de una extensión. Aparecen como pestañas en el panel 3D de la
  oficina y se abren desde el pizarrón de su sala. Cada lectura y cada acción
  se valida, tiene límite de frecuencia y queda auditada.
- **Más proveedores de IA**: Cerebras, Mistral, Together, Fireworks, Kimi,
  Qwen, Z.ai, Xiaomi MiMo y cualquier servidor compatible con OpenAI. Vienen
  con los íconos de cada marca y un selector de dos columnas.
- **Tor en los paquetes nativos.** Los builds de Linux, macOS y Windows traen
  Tor, así que una instalación nativa también puede ser accesible desde
  cualquier lado.
- **Respondé las opciones de un reporte desde Mi Oficina**; lo que elijas va
  al chat del agente.
- **Un agente puede desactivar la autoevaluación** después de cada corrida, y
  los seeds de extensiones pueden desactivarla para uno.
- **`scripts/kernl.sh`** arranca, frena, sigue los logs y chequea el stack
  local.
- **Un visor de JSON compacto** para llamadas a herramientas, resultados y
  mensajes de agentes.

### Cambiado

- **Los agentes programados corren en paralelo**, así que una corrida larga
  ya no frena a todas las demás programaciones.
- **El modelo de un proveedor conectado se elige con el selector de
  modelos**, Claude Code incluido; el modelo se prueba antes de guardarlo.
- **El stream de mensajes muestra la hora y los tokens de cada post** en sus
  propias columnas a la izquierda: el reloj, cuánto tardó el post, los tokens
  que consumió y el total de la corrida hasta ahí. Los agentes `claude_code`
  ahora reportan sus tokens por cada turno del modelo en vez de solo al final
  de la corrida.
- **El panel de oficina es más ancho**, su tablero se colorea por estado, y
  Destruir oficina se mudó del pie a una zona de peligro.
- **Los caminantes 3D toman el camino más corto por los pasillos** esquivando
  escritorios, salas de reunión y la recepción, y llevan su mensaje adentro
  de su cartel con el nombre.
- **La redirección del login de Claude se captura en el host**, así que un
  stack Docker en Linux no necesita pegar nada.
- Las preguntas sin resolver del chief le llegan al operador apenas termina su
  corrida de triage, y las corridas desatendidas le llegan al operador a
  través del chief.

### Corregido

- Los modelos de razonamiento de OpenAI (GPT-5, serie o) rechazaban todos los
  pedidos: `max_tokens` ahora se manda como `max_completion_tokens`, el
  sampling no soportado se descarta y su tope de tokens deja lugar para el
  razonamiento.
- El selector de modelos del diálogo de proveedor se abría por debajo del
  diálogo.
- Las respuestas largas de los agentes `claude_code` se cortaban en el hilo
  del chat.
- La cámara no llegaba a la oficina que estaba enfocando con algunos frame
  rates.
- Un logo de proveedor redibujado quedaba escondido detrás de la caché del
  navegador.
- Una corrida `claude_code` en sandbox podía rotar la sesión de Claude de
  Kernl y dejar a todas las corridas siguientes con "OAuth expired". Ahora los
  sandboxes reciben el access token sin el refresh token, el kernel lo
  refresca antes si vencería a mitad de la corrida, y una sesión muerta cuenta
  como falla de autenticación.

## [0.4.3] - 2026-10-08

### Actualizar desde 0.4.2

- **Los agentes ya no publican en la red social ni llaman a otras instancias
  de Kernl por su cuenta.** Un post o una respuesta de una corrida de agente
  se convierte en un borrador `social_post` en Aprobaciones, que aprobás antes
  de que salga; los follows, reacciones, cambios de perfil y llamadas de mesh
  y federación se rechazan con un mensaje que le dice al agente que te
  pregunte. `AGENT_EGRESS_STRICT=1` va más allá y hace que toda herramienta
  que publica o envía quede en modo solo borrador para los agentes, tengan
  proyecto o no.
- **Aprobaciones acepta borradores sin proyecto.** La tabla de salida se
  reconstruye en el primer arranque (migración 8) para que `project_id` pueda
  quedar vacío; los borradores existentes se copian tal cual. Las referencias
  de cuenta se guardan en la forma canónica de cada canal, así que
  `comms:<id>`, el id pelado y la dirección nombran la misma cuenta de mail.
- **Los agentes Claude Code corren solo con la sesión propia de Kernl.** En
  Docker tomaban prestado el login `~/.claude` del host y los sandboxes
  montaban las credenciales del host, así que los agentes seguían corriendo
  mientras Conexiones de IA decía que Claude Code no estaba conectado. Iniciá
  sesión una vez desde el dashboard; hasta entonces el panel del agente lo
  avisa y te ofrece el login.
- **El fixer de Kernl necesita el repo montado para funcionar.** "Que lo
  arregle Claude Code" en la pestaña de bugs de Kernl necesita
  `KERNL_REPO_PATH`, `KERNL_REPO_GIT` y `KERNL_FIX_ROOT` en `.env` (mirá
  `docker-compose.host.yml`). Si no están, el botón explica qué falta y no
  cambia nada más.

### Agregado

- **El texto de terceros queda aislado para los agentes.** Mails, posts de
  Nostr, ítems de RSS y resultados de herramientas de pares le llegan al
  modelo dentro de un único elemento `<external>` que el texto no puede cerrar
  ni falsificar; los caracteres invisibles y bidi se descartan, y los patrones
  de inyección conocidos se marcan, nunca se borran.
- **Tarjetas para compartir firmadas.** Una película, serie, disco, libro,
  link o nota compartidos viajan como una tarjeta validada estrictamente y
  firmada con la clave Nostr de quien la manda. Tus amigos pueden saber qué
  persona de Social corre en qué Kernl a través de una prueba sellada que
  firman las dos claves; nadie más se puede enterar.
- **Arreglá un bug de Kernl desde su reporte.** La pestaña de bugs de Kernl
  muestra cada reporte en línea con filtros y estado, y puede pasarle uno a un
  agente programador que trabaja en su propio worktree de git y su propio
  sandbox, en su propia branch `fix/`. El kernel commitea ahí y nunca pushea
  ni mergea.
- **Buscá mail nuevo desde la página de mail**, que corre el fetch de IMAP en
  el momento y te dice cuántos mensajes entraron. El mail IMAP conserva sus
  adjuntos, y la vista de mail los lista y los abre.
- **Toasts, confirmaciones y estados de carga propios de Kernl** reemplazan
  todos los alert, confirm y prompt del navegador. Las acciones irreversibles
  dicen qué se pierde, y desinstalar o borrar un agente, una cuenta o un
  remoto te pide que escribas su nombre; archivar, mandar a la papelera y
  bloquear en Mail actúan al instante con Deshacer. Las pantallas de todos los
  días muestran un skeleton mientras cargan y dicen qué falló, con Reintentar.
- **Iniciá sesión en Claude Code desde el agente que perdió la sesión**,
  desde su banner o debajo de la respuesta fallida en su chat; retoma apenas
  vuelve la sesión.
- **Las skills escritas como `<name>-SKILL.md`** se importan, con los
  archivos que nombran; un agente abre esos archivos con
  `kernel_skill_load(slug, file)`.
- **Una programación puede trabajar para un proyecto.**
  `kernel_agents_add_trigger` acepta un `project`; sin él, las corridas
  heredan el proyecto de una oficina que atiende exactamente uno.

### Cambiado

- **Los selectores de modelos se ordenan por uso.** Los proveedores y modelos
  que más usás aparecen primero, con un contador de llamadas al lado de cada
  modelo usado, y el menú muestra un loader mientras llega la lista de modelos
  en vez de "no hay coincidencias".
- **Los selectores de modelos ofrecen solo modelos que pueden llamar
  herramientas** donde la corrida las necesita, y marcan los que todavía no
  están verificados. Claude Code lista sus modelos reales después de un login
  por navegador, Opus 5.5 incluido.
- **Aprobaciones le da toda la pantalla al borrador**, lista los mails por
  asunto y usa sus propios colores.
- **El chip de oficina en el panel del agente abre un menú con estilo** en
  vez de la lista pelada del navegador.
- **El panel del agente ya no enlaza al panel de DevOps**; el panel de oficina
  sí.
- **La sugerencia de actualización de Docker respeta tus overrides**: arma el
  comando con los archivos compose con los que se levantó el stack.

### Corregido

- Responder varias preguntas seguidas dejaba sin entregar todas menos la
  primera; ahora el agente se relanza con todas las respuestas pendientes
  cuando termina su corrida.
- La opinión de la IA sobre una pregunta escalada mostraba como error el
  razonamiento a medio terminar de un modelo de razonamiento. Ahora tiene
  lugar para responder, un reintento y un mensaje claro cuando no hay
  respuesta.
- `/mail` fallaba con un 500 cuando lo renderizaba el servidor de desarrollo.

## [0.4.2] - 2026-10-07

### Actualizar desde 0.4.1

- **La clave de la instancia ya no cambia cuando se instala Social.** La seed
  de la instancia ahora siempre le gana a la de la persona de Social; una
  seed que existe pero no se puede descifrar apaga el peering en vez de
  generar una identidad nueva. Las instalaciones cuyas amistades se hicieron
  con la clave de la persona la conservan.
- **El Chief y los agentes de sistema del núcleo están siempre prendidos.**
  Desactivar o borrar el Chief, Agent Offline Monitor, Agent Factory o Data
  Retention se rechaza con un 409, y el corte por fallas nunca los pausa.

### Agregado

- **Mandá texto y archivos a tus amigos de Kernl**, por la LAN, una URL
  pública o Tor: ofertas firmadas, partes reanudables de 8 MiB con hashes,
  vencimiento a las 24 h. Social → Compartir tiene el editor y la actividad;
  Commander suma "Mandar a un amigo" y permite recorrer los archivos
  recibidos. El peering anuncia las direcciones LAN reales (`KERNEL_LAN_URL`
  en Docker), un puerto 3088 que solo deja pasar rutas firmadas, y una
  dirección manual por amigo.
- **Pedile a la IA su opinión sobre una pregunta escalada.** Si está de
  acuerdo con una opción, esa opción queda marcada como recomendada; si no,
  propone su propia respuesta.
- **La pestaña Workspace separa los archivos propios del agente del repo** en
  el que trabaja.
- **Copiá la vista previa del issue de un bug de Kernl** tal cual se
  publicaría.

### Cambiado

- `/projects` tiene su propia paleta cálida, colores e iniciales por
  proyecto.
- El menú Herramientas queda oculto salvo que esté activado Configuración →
  General → "Mostrar el menú Herramientas".
- Los temas incluidos cumplen el contraste WCAG AA.
- El login de Claude Code por terminal se explica paso a paso, y en Windows
  nombra al Símbolo del sistema.

### Corregido

- Los agentes no podían correr en una instalación solo con Claude Code, como
  en un Windows recién instalado: el executor buscaba la sesión en
  `~/.claude`.
- Las herramientas de extensiones se publicaban con un esquema de entrada
  vacío, así que los agentes adivinaban los nombres de los parámetros.
- Una corrida de agente se pasaba de su presupuesto de tokens por un turno
  entero, y retomar una corrida que el presupuesto había frenado fallaba en
  su primer turno.
- Un agente despertado no podía encontrar ni dar por recibidas las cartas por
  las que lo habían despertado.

## [0.4.1] - 2026-10-06

### Actualizar desde 0.4.0

- **Los datos viejos ahora se borran todas las noches, con políticas de
  retención que vienen activadas.** Reemplazan al viejo agente
  `script:cleanup`, que se retira en el primer arranque. De entrada: las
  corridas completadas de agentes sin modelo (polls, chequeos programados) a
  los 14 días, las corridas fallidas o canceladas de cualquier agente a los
  60, el log de eventos de agentes, las versiones viejas de prompts y las
  propuestas de evolución rechazadas a los 30, las notificaciones leídas a
  los 7, y el uso diario de modelos a los 365. Las corridas completadas de
  agentes que usan un modelo alimentan su memoria y se conservan: esa
  política viene apagada. Revisá o cambiá cualquiera en Sistema →
  Almacenamiento antes de la primera noche si querés guardar más.
- **Se rechaza una carpeta de oficina o de agente que el kernel no puede
  ver.** Configurar el repo de una oficina o el `__cwd_path__` de un agente
  con una carpeta del host que está fuera de todos los montajes de un kernel
  en Docker ahora responde 400 (el repo de una oficina además tiene que tener
  permiso de escritura), en vez de guardarlo y dejar que el agente trabaje
  calladito en otro lado. El Office Kit igual registra ese repo en sus
  agentes, con una advertencia, para que la oficina empiece a trabajar en
  cuanto se monte. Las carpetas que ya estaban guardadas así se reportan una
  vez al arrancar. Para darles sus repos a las oficinas, definí
  `KERNL_PROJECTS_ROOT` en `.env` (lo monta en lectura-escritura
  `docker-compose.host.yml`); si no está, no cambia nada.
- **El modelo principal elige el motor de un agente Claude Code en los dos
  sentidos.** La 0.4.0 pasaba un agente al executor del kernel cuando su
  modelo no era Claude; ahora elegir un modelo Claude Code (SDK) también lo
  pasa al executor `claude_code`, y cualquier otro modelo, incluido un modelo
  Claude por la API, al del kernel. Los agentes conservan su motor hasta que
  se cambie su modelo principal.
- **`GET /api/agents/:id/cwd-files` lista un solo nivel.** Devuelve la raíz,
  o la carpeta indicada por `?dir=`, con la cantidad de entradas de cada
  subcarpeta; las carpetas de más de 500 entradas se cortan, y `truncated` y
  `total` lo indican. Antes devolvía el árbol entero en una sola respuesta.

### Agregado

- **Conectá Claude Code con un botón.** "Conectar con mi suscripción" abre la
  página de aprobación de Claude en tu navegador; la aprobás y Kernl toma la
  sesión solo — sin terminal, sin comandos para pegar. Corre el login propio
  del CLI oficial, así que Kernl sigue sin ver nunca el token. En Docker,
  donde la aprobación no encuentra sola el camino de vuelta al contenedor,
  Kernl abre la página y vos pegás la dirección en la que quedó tu navegador
  — igual sin terminal.
- **Claude Opus 5.5 en los agentes Claude Code.** El SDK de agentes de Claude
  pasa a la 0.3.290, que trae Claude Code 2.1.290; la 2.1.114 que reemplaza
  era rechazada por la API para Opus 5.5 ("version 2.1.280 or newer is
  required").
- **Documentos, fotos y videos cortos en los chats.** Adjuntá hasta diez
  archivos a un mensaje, en el chat, el chat de la oficina 3D y el creador de
  oficinas. Las imágenes se achican, los PDF y documentos de Word se leen
  como texto, y los videos de hasta tres minutos se muestrean en frames, y se
  transcriben cuando ya hay un modelo whisper en disco, así el modelo ve lo
  que se mandó.
- **Sistema → Almacenamiento.** Muestra qué ocupa lugar en la base de datos,
  tabla por tabla, cuánto liberaría cada política de retención, y te deja
  prender o apagar políticas, cambiar sus días y correrlas en el momento, con
  progreso. Las extensiones traen sus propias políticas; Cinema y Music suman
  un tope al tamaño de su catálogo.
- **Apagá una oficina.** Una oficina apagada conserva sus agentes,
  programaciones y lote, pero no corre nada adentro: las programaciones y los
  disparadores de eventos la saltean y sus corridas en curso se cancelan. El
  agente principal nunca se frena. Hay un botón de encendido en las tarjetas
  de oficina y en el panel de oficina, y las oficinas apagadas se ven
  atenuadas en 3D.
- **Los agentes creados sin prompt reciben un mandato completo**, que escribe
  el modelo a partir de su título, rol, oficina y equipo.
- **Una oficina compartida puede trabajar para cualquier proyecto.** El
  proyecto de quien llama define de quién es el trabajo de una corrida, así
  que la memoria, la bandeja y los archivos quedan separados por proyecto; a
  una corrida sin proyecto se le pide que lo defina primero. El chat del
  agente lleva un proyecto, que se elige en la pestaña cuando la oficina
  atiende varios, con su propio hilo cada uno. Las extensiones leen el
  proyecto de la corrida con `projects.current()`.
- **Los chats se agrupan según dónde arrancaron** (oficina 3D, dashboard,
  MCP, mensajería, setup) y se titulan por tema después del primer
  intercambio (`CHAT_TITLE_MODEL` elige el modelo). Reabrir el chat 3D de un
  agente retoma su última conversación.

### Cambiado

- **El menú de modelos lista solo lo que funciona**: los proveedores que no
  están configurados, o que no encontraron modelos, quedan afuera, y Claude
  Code (SDK) aparece primero. Los modelos de Claude Code se pueden elegir como
  modelo principal de cualquier agente, ya que elegir uno pasa al agente al
  motor que lo corre. La sección Modelo del agente ahora es solo la lista de
  modelos; el switch de motor y sus notas ya no están.
- **La pestaña Workspace abre las carpetas a demanda.** Carga la carpeta del
  agente de a un nivel en vez del árbol entero: un repo real montado desde el
  host respondía con 224.741 entradas y 35 MB, y la pestaña se colgaba. Ahora
  la raíz llega en unos pocos kilobytes.
- **La pestaña Workspace muestra dónde trabaja de verdad un agente** cuando
  su `__cwd_path__` no está montado en el contenedor, en vez de una carpeta
  vacía.
- **LIVE se lee mejor.** Cada paso es una línea con su resultado y su tiempo
  como etiquetas; los nombres de herramientas son legibles, con el servidor
  MCP en su propia etiqueta; un paso que abriste queda abierto mientras
  llegan eventos nuevos; y se muestra la corrida entera, no sus primeros 60
  pasos.
- **Borrar una oficina ahora es "Destruir oficina"**, con una confirmación más
  clara y una demolición en el mundo 3D.
- **El escritorio del chief queda más lejos de la pared del fondo.**
- **Chatear con un agente ya no pasa su respuesta por sus cadenas**, y el
  tráfico de las cadenas queda fuera del chat. Las respuestas guardadas en
  memoria ya no se cortan a los 2.000 caracteres, y los chips de sugerencias
  debajo del chat ya no están.

### Corregido

- Pegar la redirección de un login de Claude Code en Docker siempre se
  rechazaba: el CLI escuchaba en `::1` mientras el kernel llamaba a
  `127.0.0.1`. Ahora se prueban los dos.
- `services/kernel/package-lock.json` se había quedado atrás de
  `package.json` (le faltaba `mammoth`), lo que habría roto el `npm ci` del
  build de release.
## [0.4.0] - 2026-10-04

### Actualizar desde 0.3.2

- **Sin `TIMEZONE`, el kernel ahora usa la zona horaria de esta máquina**, no
  UTC. En una Mac es tu propia zona; en un contenedor sigue siendo UTC. Esto
  mueve más que el "hoy": **los agentes programados corren a esa hora local**
  (un agente configurado en `0 8 * * *` corría a las 08:00 UTC y ahora corre a
  las 08:00 tuyas). Poné `TIMEZONE=UTC` si querés el comportamiento anterior.
- **Las horas de recordatorios y eventos sin zona son hora local.**
  `2026-03-01T09:00` antes no significaba nada concreto (los recordatorios lo
  comparaban como si fuera UTC); ahora es las 09:00 en `TIMEZONE`. Los
  recordatorios y eventos existentes guardados así se reescriben como
  instantes UTC en el primer arranque, interpretados de la misma manera. Las
  horas con `Z` o con offset no cambian.
- **Configurá `KERNEL_ENCRYPTION_KEY` antes de actualizar si usás conexiones
  de GitHub, GitLab o Gitea, y no la pierdas.** Sus tokens y las claves
  privadas de las GitHub Apps se guardaban en texto plano; con una clave
  configurada se cifran en el primer arranque. Si después cambiás o perdés la
  clave, quedan ilegibles: tenés que volver a agregar la conexión. Sin clave
  quedan como estaban.
- **Crear un contacto con un teléfono o email que ya existe lo fusiona con
  ese contacto** en vez de agregar un duplicado, por cualquier camino (tool,
  RPC, HTTP): ahora pasa por el mismo servicio que la tool MCP.
- **Borrar una tarea por HTTP ahora es un borrado lógico**, igual que en todos
  lados; una tarea borrada ya no aparece en la lista del dashboard.
- **El email entrante (`POST /api/comms/inbound`) necesita
  `COMMS_INBOUND_TOKEN`**, enviado en el header `X-Inbound-Token`. Un relay
  que mandaba `?token=` o que dependía de que el token no estuviera
  configurado deja de entregar hasta que lo actualices.
- **Un body de request vacío o mal formado da 400** (413 si pasa los 10 MB) en
  la API HTTP, donde la mayoría de las rutas respondían 500. Algunos mensajes
  de 500 ahora dicen `Error: …`.
- **Issues ya no existe.** La página de Issues, su pestaña en el menú Work, su
  extensión y las tools `kernel_issues_*` se sacaron del core. Los agentes o
  scripts que llamaban a esas tools dejan de encontrarlas. Los issues
  sincronizados quedan en la base, intactos, pero ya nada los lee.
- **El stack de Docker ahora levanta por defecto el motor de tiempo real
  (`mtw-request`) y el bridge de WhatsApp.** Ya no necesitan
  `--profile torrents`, y `BRIDGE_ENABLED` y `RUST_BRIDGE_ENABLED` vienen en
  `true` por defecto. Un `docker compose up` pelado baja dos imágenes más y
  crea los volúmenes `mtw-torrents`, `mtw-whatsapp-sock` y
  `mtw-whatsapp-data`. Las descargas de torrents ahora viven en un volumen,
  así que recrear el contenedor las conserva. Poné las dos variables en
  `false` para quedarte con el stack anterior, solo con el kernel.
- **Las carpetas del host pasaron a un overlay opcional,
  `docker-compose.host.yml`.** El `docker-compose.yml` por defecto ya no monta
  carpetas del host en el kernel (antes montaba una ruta fija). Si navegás una
  carpeta del host con el Filesystem Commander, o corrés agentes
  `claude_code` con tu login de Claude Code (ahora montado en
  lectura-escritura para que el CLI pueda renovar su sesión), configurá
  `KERNL_FS_ROOT` en `.env` y agregá `-f docker-compose.host.yml` a cada
  comando `docker compose` del stack. `HOST_HOME` ahora toma por defecto tu
  `$HOME`.
- **La voz está activada salvo que pongas `VOICE_ENABLED=false`.** Los motores
  por defecto son locales y gratis (whisper.cpp para escuchar, Piper para
  hablar). Las variables viejas siguen andando:
  `VOICE_STT_PROVIDER=local-whisper` significa whisper.cpp, y
  `VOICE_TTS_PROVIDER=system` pasa a ser `auto`. La voz de Piper en español
  (unos 110 MB) se descarga en el volumen de datos la primera vez que se usa.
- **Si elegís para un agente de Claude Code un modelo que no es de Claude, el
  agente pasa al executor propio del kernel.** Antes la elección se guardaba
  pero nunca se usaba, y cada corrida fallaba en su primer turno.

### Agregado

- **ECC como fuente de skills por defecto.** El catálogo del marketplace
  ahora se suscribe a [affaan-m/ECC](https://github.com/affaan-m/ECC) (MIT,
  ~290 skills), fijado en `v2.2.1`. Solo se agrega la suscripción: no se
  instala ninguna skill. Se agrega una vez por base de datos, así que si te
  desuscribís, queda así. El catálogo se llena en la próxima sincronización
  de repos (cada 6 horas, o con "Sync" en el marketplace).
- **El canal del agente principal corre con cualquier modelo conectado**, con
  un selector de modelo en su encabezado; los proveedores sin sesión siguen
  en el menú, atenuados, con el motivo.
- **El progreso de la actualización se ve en el banner**, no solo en
  Settings → About.
- **La búsqueda de trabajo es una extensión** (`automation/job-hunter`),
  instalada y activa por defecto; sus handlers conservan los nombres, así que
  los agentes existentes siguen andando.
- **El dashboard abre en el mundo 3D**, que aparece antes que Offices. Una
  nueva pestaña Offices al lado lista todas las oficinas con su estado. Pasar
  de una a otra no recarga el mundo.
- **Las extensiones pueden sumar sus propios edificios al mundo 3D.** Una
  extensión que declara un world plugin (incluidas las pagas) recibe un lote
  en el terreno y dibuja ahí su edificio.
- **Las oficinas nuevas se construyen en lotes fijos.** Crear, agrandar o
  borrar una oficina nunca mueve otra. Los lotes libres muestran un cartel de
  "Lote disponible", y al hacer clic en uno se abre el asistente de nueva
  oficina. Una oficina creada con el mundo abierto se construye en pantalla:
  una cuadrilla levanta las paredes y después los agentes llegan a sus
  escritorios. Podés saltear la animación.
- **Proyectos.** Una oficina puede atender varios productos o negocios. Las
  corridas, la memoria, los aprendizajes, las cartas y las programaciones
  pertenecen a un proyecto. En una corrida de proyecto, las tools que publican
  o envían algo escriben en cambio un borrador en una bandeja de salida, y no
  sale nada hasta que lo aprobás. Los borradores aprobados salen por email,
  newsletter, WhatsApp o LinkedIn. Se respetan las marcas de no contactar y
  los links de desuscripción. Un proyecto puede conectar sus propios datos
  con un pull de snapshot y webhooks firmados
  (`docs/project-connector-v1.md`). Las aprobaciones pendientes se ven en el
  resumen de Work.
- **Los agentes pueden buscar negocios en Google Maps** una vez que guardás
  una API key de Google Places en Settings → Integrations.
- **Hablale al Chief.** Un botón de micrófono en el chat y en el canal del
  Chief, con respuestas habladas que podés activar, más notas de voz en
  Telegram. El reconocimiento de voz y la voz se configuran en Settings → AI
  → Voice, con una prueba de micrófono. El reconocimiento puede usar
  whisper.cpp, Groq u OpenAI; la voz puede ser Piper, OpenAI o ElevenLabs.
- **Conectá un buzón desde Settings o desde el asistente de configuración.**
  El proveedor se detecta a partir de la dirección, IMAP y SMTP se prueban
  antes de guardar, y la tarjeta te guía con las contraseñas de aplicación
  cuando el proveedor las pide. Las cuentas conectadas se listan con el
  estado de sincronización y la cantidad de no leídos, y cada una enlaza a su
  buzón.
- **Correo IMAP en la vista de mail.** Los mensajes se decodifican, los
  cuerpos HTML se muestran con las imágenes remotas bloqueadas, y cada cuenta
  muestra su estado de sincronización. Las cuentas de Gmail se dividen en las
  pestañas Principal, Notificaciones, Promociones, Social y Foros.
- **La clasificación y el análisis de mail pueden correr en un proveedor
  elegido** (`comms.llm.provider`, opcionalmente `comms.llm.model`). Si ese
  proveedor falla o está desconectado, toma la posta la cadena por defecto.
- **Vinculá WhatsApp desde Settings o desde el asistente de configuración**
  con un código QR o un código de teléfono. La sesión sobrevive a las
  actualizaciones, así que no te va a pedir que escanees el QR de nuevo.
- **Los paquetes nativos traen el motor de tiempo real y el bridge de
  WhatsApp.** Las instalaciones de Linux, macOS y Windows (MSI y zip) los
  supervisan como sidecars; en Windows se comunican por named pipes.
- **Uso de tokens por modelo, por llamador y por día** en Settings → AI →
  Token usage. Se cuenta cada llamada a un modelo, incluidas las de la
  suscripción de Claude Code y las corridas de agentes, que antes no se
  contaban. Los modelos cuyo proveedor no informa costo se valúan con la
  tabla de precios de LiteLLM.
- **Las corridas de agentes interrumpidas se retoman.** Una corrida cortada
  por un reinicio sigue desde donde quedó. Las llamadas a tools cuyo
  resultado se perdió nunca se repiten; al agente se le avisa que su
  resultado es desconocido. Las corridas más viejas se pueden retomar a mano
  (`kernel_agents_resume`). Los reintentos automáticos tienen tope
  (`KERNEL_AGENT_RESUME_WINDOW_MS`, `KERNEL_AGENT_MAX_AUTO_RESUMES`), así que
  una corrida que tira el kernel no puede tirarlo en cada arranque. Las
  corridas también registran condiciones (modelo listo, interrumpida,
  retomada, abortada) con un motivo.
- **Workspaces de oficina declarativos.** Una oficina puede declarar qué
  tiene que haber en su carpeta: repos de git para clonar, archivos para
  sembrar, y los servidores MCP y las skills que comparten sus agentes de
  Claude Code (`kernel_agents_workspace_apply`). Antes de cada corrida la
  carpeta se pone al día con esa especificación. Los checkouts existentes
  nunca se resetean, y una corrida cuya carpeta no se puede preparar falla
  con el motivo.
- **Los agentes de una oficina pueden consultarle al Chief.** El Chief
  responde lo que puede y te pasa el resto en My Office. Los agentes que no
  responden cuando un colega les escribe se vuelven a despertar hasta que
  acusan recibo de la carta.
- **La oficina del Chief muestra lo que te necesita.** Las fallas se agrupan
  y se explican, y las resueltas quedan marcadas. Cada una se puede arreglar
  con un clic o pasársela al Chief. Lo que descartás queda recordado.
- **El Chief puede reportar bugs del propio Kernl.** Los bugs aparecen en una
  pestaña de My Office con el contexto de la corrida censurado. Un bug se
  convierte en issue de GitHub solo después de que lo aprobás.
- **Los pedidos de permiso de tools se muestran en línea** en el canal del
  Chief y en el chat, con "Permitir todo" para el resto de la sesión.
- **Un panel de agente rediseñado.** Las pestañas Overview y Settings quedan
  bajo un encabezado de una línea. El modelo se cambia desde un chip en el
  encabezado. Correr y frenar usan el mismo botón, y la programación es un
  switch de encendido/apagado. El mandato se abre por defecto, renderizado
  como markdown. Al pasar el mouse sobre una skill se explica qué hace,
  traducido por el modelo externo más barato.
- **Pestañas LIVE e HISTORY legibles.** Cada paso muestra la llamada al lado
  de su resultado, y cada fila se abre con el detalle completo. Las llamadas
  idénticas repetidas se agrupan en una sola entrada "×N", y las fallidas
  quedan marcadas. Cuando un agente actúa sobre otro agente, el paso se
  muestra como una tarjeta con el destinatario y el resultado.
- **El mundo 3D cobra vida.** Las cartas entre colegas vuelan de escritorio
  en escritorio. Los comandos del Chief nombran al agente al que apuntan.
  Al hacer clic en una mesa de reunión se ve en qué están trabajando los dos
  agentes que están ahí.
- **Cambios visuales en el mundo 3D.** Hay una capa opcional de realismo
  fotográfico. Se rediseñaron la recepción, la sede central y la oficina de
  DevOps, el lobby tiene alfombra mate, y los agentes entran por la puerta.
  Las placas de los racks de DevOps abren el repo.
- **El resumen de Social muestra lo que necesita atención** en mail,
  contactos e IRC. Su menú queda solo con Overview, Mail, Contacts e IRC.
- **La configuración de las extensiones puede ofrecer las cuentas de mail de
  Kernl** como opciones.
- **Una compra pendiente en la tienda se puede retomar o cancelar.** Antes,
  cerrar la pestaña de Stripe dejaba la tarjeta en "Esperando el pago" hasta
  24 horas.
- **La licencia va primero en Settings.** Una licencia pegada se guarda en un
  solo paso, y se acepta una licencia copiada de un email en el que los
  saltos de línea se convirtieron en espacios.
- **Los chats nuevos arrancan con el último modelo que elegiste en un chat.**

### Corregido

- **Un proveedor sin cuota podía cortar el fallback al siguiente.** Cuando no
  se podía escribir la tabla que recuerda los proveedores agotados, el error
  se escapaba y la corrida fallaba en vez de seguir; ahora esa escritura es
  best effort y el fallback continúa.
- **No se podía conectar Claude Code desde la app de macOS.** El .dmg no
  traía el CLI `claude`, así que el paso de inicio de sesión mostraba un
  `claude` pelado que respondía "command not found", y no había forma de usar
  una suscripción Pro o Max. Ahora el CLI viene dentro de la app, como ya
  pasaba en Windows, y el comando de inicio de sesión, el proveedor del chat
  y los agentes corren todos el mismo binario.
- **Se perdían las respuestas largas en Discord y Telegram.** Las plataformas
  rechazan un mensaje de más de 2000 / 4096 caracteres y nada lo partía;
  ahora las respuestas se dividen en límites de párrafo, línea o palabra,
  dejando intactos los bloques de código.
- **Las páginas de extensiones perdían el texto del contenido sanitizado**
  (ítems de RSS, noticias, cuerpos e hilos de email): el sanitizador
  compartido eliminaba los nodos de texto.
- **Una escritura lenta del dashboard podía ejecutarse dos veces.** Cuando el
  WebSocket andaba lento, el dashboard también mandaba el request por HTTP,
  así que un "Run", "Create" o "Publish" lento podía ejecutarse dos veces.
  Ahora las escrituras van por un solo camino, y un error que respondió el
  kernel no se reintenta.
- **Los dos caminos del dashboard respondían distinto.** Cada acción
  accesible por RPC sobre WebSocket y por HTTP ahora corre una sola función.
  Entre lo que eso arregló: "Run now" por WebSocket dejaba `{{event.*}}` en
  el objetivo y se salteaba el circuit breaker; las actualizaciones de
  agentes por WebSocket perdían campos como wake-on-inbox; el chat por
  WebSocket perdía los adjuntos; los feeds de las columnas de noticias y el
  mapa de arquitectura nunca anduvieron por WebSocket; las fallas se
  mostraban como éxito.
- **La búsqueda de alimentos fallaba siempre** (nutrición, incluida la tool
  MCP).
- **Otros arreglos encontrados durante la unificación:** un feed RSS no se
  podía desactivar por WebSocket; las acciones de la página de entrenamiento
  nunca llegaban al kernel por WebSocket; quitar un ítem de la lista de
  compras por HTTP respondía 404; borrar un contacto con interacciones
  fallaba; crear un recurso de aprendizaje sin todos los campos fallaba; un
  `#tag` en la búsqueda de notas era un error de sintaxis; una transacción de
  finanzas guardaba un monto con signo pero movía el saldo por su valor
  absoluto; `GET /api/agents/:id/memory` ignoraba `?limit=`; revocar el
  inicio de sesión de un servidor MCP nunca hacía nada; el fallback del
  estado de Google consultaba el endpoint equivocado.
- **Un borrador de oficina que no pasa la validación tiene un intento de
  reparación**, y el error nombra al modelo que falló.
- **"Hoy" era el día UTC.** En UTC-3 pasaba a ser mañana a las 21:00: el
  briefing de la mañana, las tareas que vencen hoy y las vencidas, el
  calendario, la agenda, los conteos de "completadas hoy" y la fecha que se
  les informa a los agentes cambiaban antes de tiempo, y un evento o
  recordatorio de la noche aparecía en el día siguiente. Ahora cada límite de
  día sigue a `TIMEZONE`, y las horas en briefings y notificaciones se
  muestran en esa zona.
- **Un recordatorio diario o semanal se corría una hora en cada cambio de
  horario de verano**; ahora mantiene su hora local. `/remind … at 9am`
  significaba las 09:00 en la zona del servidor (UTC en un contenedor); ahora
  significa en la tuya.
- **Un recordatorio que vencía más temprano hoy no contaba como vencido** en
  `/status` ni en los briefings hasta el día siguiente (su hora se comparaba
  como texto contra un "ahora" con otro formato).
- **Listar eventos hasta una fecha dejaba afuera los eventos de ese día.**
- **Una migración que fallaba a la mitad quedaba aplicada a medias**, sin
  registrarse, y volvía a correr en el próximo arranque sobre el esquema
  parcial. Ahora cada migración se aplica entera o no se aplica.
- **Las tools aceptaban cualquier `limit`.** 37 tools pasaban un `limit` sin
  tope directo a SQL; ahora tiene un tope por tool (un valor mayor se
  recorta, no se rechaza). Los argumentos de tools con valor por defecto ya
  no figuran como obligatorios, y los argumentos `.optional().default()` se
  publican con su tipo real.
- **System → Processes decía siempre "System registry not available".** La
  página nunca se suscribía al canal que lee, y el canal no incluía el flag
  `available` que la página espera.
- **La página de una campaña no mostraba destinatarios**; ahora lista cada uno
  con su estado y error, y cuenta enviados, fallidos y pendientes.
- **La configuración de los canales se abría vacía.** Los formularios de
  WhatsApp y de canal genérico leían un campo que nadie mandaba; ahora
  muestran la configuración guardada, con los campos de contraseña
  enmascarados.
- **Crear, pausar o cancelar una suscripción podía no hacer nada sin
  avisar** cuando la conexión en vivo estaba caída; ahora cae a HTTP.
- **Una corrida que fallaba antes de arrancar quedaba "activa" para siempre**
  (sin tools, sin proveedor utilizable): ahora siempre se saca de las
  corridas activas.
- **El reset de rate limit de `750ms` de un proveedor se leía como 750
  minutos**, y por eso esperaba el tope de 15 segundos. Ahora se entienden
  milisegundos y horas.
- **Las credenciales de Google guardadas desde el dashboard nunca se leían**,
  así que vincular Gmail siempre decía "credentials not configured". Ahora la
  configuración guardada se aplica al arrancar, antes de que inicie cualquier
  módulo, y guardar tiene efecto sin reiniciar. Las variables de entorno
  reales siguen teniendo prioridad.
- **La clasificación de emails fallaba en cada lote con modelos de
  razonamiento.** Se quedaban sin tokens a mitad del razonamiento, o un
  corchete en su razonamiento rompía el parseo.
- **La bandeja de mail se quedaba en "Loading"** después de elegir una
  cuenta. Una acción que la conexión en vivo no conoce ahora cae a HTTP.
- **Una licencia rechazada reemplazaba a la que funcionaba.** Ahora la
  licencia actual sigue activa cuando se rechaza una pegada.
- **El resultado de una tool podía quedar etiquetado con la tool
  equivocada** cuando un turno hacía dos llamadas (por ejemplo, una
  actualización de agente mostrada como salida de ToolSearch).
- **El lanzador portable de Linux fallaba cuando se iniciaba a través de un
  symlink en el `PATH`.**
- **Un agente abierto en la pestaña History desde un link no mostraba
  corridas.**
- **El Chief se reportaba a sí mismo**, entrando a My Office para entregar su
  propio reporte.
- **Los eventos en vivo de los agentes se mostraban dos veces**, y en el
  mundo 3D se podían dejar dos paquetes en el mismo lugar.

### Seguridad

- **Una tool de workspace ya no toma la oficina del llamador de un
  argumento.** Un `flow_id` explícito pisaba la identidad del llamador, así
  que cualquier agente podía llegar a los workspaces privados de otra
  oficina. Los agentes CLI, cuya identidad llega con el request, ahora
  también reciben su propia oficina.
- **Los adjuntos y los streams de chat respondían
  `Access-Control-Allow-Origin: *`.** Ahora siguen la allow-list de CORS
  opcional del servidor. Los adjuntos HTML y SVG se descargan en vez de
  renderizarse en línea desde el origen del kernel.
- **Las credenciales de las forjas se cifran en reposo** (ver Actualizar).
  Una conexión cuyas credenciales no puede abrir la clave actual se marca
  como ilegible, lo indica en su prueba y en el listado, y nunca se envía a
  la forja.
- **`POST /api/comms/inbound` fallaba abierto.** Sin `COMMS_INBOUND_TOKEN`
  aceptaba cualquier email; ahora responde 503 hasta que se configura el
  token, lo acepta solo en el header `X-Inbound-Token` (ya no en `?token=`),
  y lo compara en tiempo constante.
- **Las API keys, tokens y cookies de Twitter/X se mandaban al dashboard** en
  cada listado de cuentas. Ahora van enmascarados; si dejás una credencial en
  blanco al editar, se conserva la guardada. La configuración de los canales
  enmascara sus secretos de la misma forma.
- **Las actualizaciones de comms escribían cualquier columna que nombrara el
  llamador.** Ahora el servicio aplica su propia allow-list de columnas.
- **El sandbox de Docker falla cerrado.** Se rechaza una allowlist de salida o
  un nombre de red inválido; antes, dejaba la red abierta sin avisar. Los
  procesos de agentes en sandbox ya no heredan el entorno ni los secretos
  del kernel.
- **Las especificaciones de workspace rechazan entradas inseguras.** Se
  rechazan las rutas fuera del workspace, y las URLs de repos o branches que
  git podría interpretar como opciones.
- **`/api/comms/unsubscribe/` es accesible sin el token de la API**, porque la
  gente que hace clic en los links de desuscripción no lo tiene.

### Cambiado

- Una gran reestructuración interna sin cambios de comportamiento buscados
  más allá de lo anterior: un único helper de rutas HTTP, una operación por
  acción del dashboard, tools tipadas y factories de módulos en el SDK de
  extensiones, plomería compartida de canales y forjas, el executor de
  agentes dividido en fases, un único loop de reintento y fallback en la capa
  de LLM, una única librería de frontend compartida por el dashboard y las
  páginas de extensiones, fuentes de calendario aportadas por los módulos
  dueños de cada una, y entry points de extensiones generados.

### Eliminado

- **Issues** (página, extensión, tools) y la página de analytics de contactos
  que no se usaba. Ver Actualizar.

## [0.3.2] - 2026-09-18

### Agregado

- **Conectá cualquier proveedor de LLM desde una sola pantalla.**
- **Las extensiones importan el kernel desde un SDK versionado**, y leen las
  credenciales a través de él.

### Corregido

- Un nombre de modelo inválido ya no tira abajo a todo un proveedor.
- Los assets del catálogo de proveedores vienen con la instalación.
- El pie del asistente de configuración ya no queda debajo de los estilos de
  la barra lateral.
- Una actualización solo se entrega a un helper que realmente arrancó.
- Los procesos huérfanos del contenedor del kernel se recolectan.
- Las corridas viejas de agentes vuelven a podarse (se siembra el agente Data
  Cleanup), y el dashboard de agentes deja de escanear `agent_runs`.
- archive.org: las corridas de ingesta se cierran cuando su cursor deja de
  avanzar, a la API de scrape se le piden al menos 100 filas, y los índices
  del catálogo se reconstruyen solo cuando llegan títulos nuevos, como mucho
  una vez por hora durante un backfill.
- El visor de emails enviados se cierra con Escape.
- Los errores se loguean con su mensaje y su stack en vez de `{}`.

## [0.3.1] - 2026-09-13

### Actualizar desde 0.3.0 o anterior

- **Instalá esta versión a mano una vez.** Los arreglos de abajo están en el
  actualizador, y una copia instalada se actualiza con el actualizador que ya
  tiene, que es justamente el que no puede. En Windows corré el MSI nuevo (o
  descomprimilo encima de la copia portable), en macOS abrí el dmg nuevo, en
  Linux volvé a correr `install.sh`. Todas las actualizaciones siguientes se
  hacen desde el botón "Update now".

### Agregado

- **Reiniciá Kernl desde el dashboard** (Settings → About). Lo relanza de la
  misma forma en que se inició la instalación (start.bat, la .app, la unidad
  de systemd, la política de reinicio del contenedor), así que una extensión
  actualizada toma efecto sin cerrar una ventana de consola ni andar buscando
  un acceso directo. `POST /api/update/restart` hace lo mismo.

### Corregido

- **Todas las páginas de extensiones salían en blanco en Windows.**
  `/ext-assets` verificaba la contención con `startsWith(dir + "/")`, que
  nunca coincide con una ruta con barras invertidas, así que Cinema y todas
  las demás páginas de extensiones respondían 404. Ahora todas las jaulas de
  rutas del kernel, las extensiones y el dashboard comparan a través de
  `relative()`, sin distinguir mayúsculas en Windows, y el smoke test del
  release de Windows pide una página de extensión.
- **Los subtítulos offline fallaban en una PC sin el runtime de Visual C++.**
  whisper-cli y onnxruntime importan MSVCP140, VCRUNTIME140 y VCOMP140; los
  paquetes de Windows los llevan al lado de los binarios, y el release falla
  si faltan.
- **Cinema en Windows:** los videos convertidos se reproducían en negro
  (`/api/cinema/media/convert/file` respondía 401), whisper abortaba con un
  nombre de perfil con tildes, una descarga de modelo interrumpida dejaba un
  modelo truncado al que se le confiaba para siempre, y una extracción
  fallida dejaba su WAV en la carpeta temporal.
- **Los paquetes de extensiones no se resolvían para usuarios comunes de
  Windows.** El link del payload era un symlink de directorio, que necesita
  permisos de administrador; ahora es una junction.
- **Claude Code en Windows.** El CLI se encuentra sin `which`; las tools del
  kernel llegan al chat y a los agentes por HTTP con el token de la API en
  vez de un socket Unix bajo `/tmp`; las reglas de permisos de los agentes
  usan la forma absoluta `//path` (una sola barra inicial ancla en el origen
  de la configuración y nunca coincidía en ninguna plataforma), y los
  agentes Docker usan el bridge stdio que realmente se distribuye.
- **Tools y rutas solo POSIX en Windows:** exec y búsqueda de repos,
  instalaciones de plugins desde zip, el workspace evolver, las copias
  remotas del filesystem-commander y su guarda que impide borrar una raíz,
  los escaneos de seguridad fuera de la carpeta de datos, el mensaje del
  certificado de IRC, el bloqueo de `data/` de `kernel_code_read`, `HOME`,
  el frontmatter con CRLF, `tar` tomado del PATH, y una ventana de consola
  cerrada que se salteaba el apagado limpio.
- **El dashboard rechazaba rutas de Windows** en Filesystem, Workspace, el
  registro de repos, Files y la página de licencia, y mostraba ⌘K en
  teclados sin tecla ⌘.
- **Las actualizaciones de extensiones** toman un lock por extensión,
  actualizan las extensiones incluidas en la carpeta de datos en vez de la
  carpeta de instalación, sobreviven a una carpeta que Windows mantiene
  bloqueada, y ya no borran la copia distribuida al desinstalar.
- **Los agentes en sandbox sobre un stack con volúmenes con nombre escribían
  en un `/workspace` vacío** y perdían sus archivos con el contenedor. El
  workspace se monta desde el volumen de datos, y el panel del agente
  muestra la carpeta de oficina en la que el agente corre de verdad.
- **macOS nunca podía actualizarse desde la app.** El bundle se buscaba dos
  carpetas arriba de `Contents/Resources` y después se exigía que terminara
  en `.app/Contents`, cosa que nunca pasa, así que cada intento se rechazaba
  con "could not work out which directory to replace". El chequeo siguiente
  verificaba la firma de la app ya instalada en vez de la descargada, y
  rechazaba porque los releases todavía no están firmados. Ahora se verifica
  el bundle descargado: una firma rota se rechaza, y un build sin firmar se
  instala sacándole el atributo de cuarentena. Una app que corre
  traslocada desde Descargas, desde la imagen de disco o desde una carpeta en
  la que la cuenta no puede escribir lo avisa antes de descargar nada.
- **Las instalaciones por paquete se actualizan desde la app.** El .deb o
  .rpm se descarga, se verifica y se instala con el pedido de administrador
  del escritorio (pkexec), y después Kernl se reinicia por systemd, o se
  relanza si se había iniciado a mano. Sin pkexec, el mensaje es el comando
  de instalación exacto para el archivo ya descargado. Antes sugería
  `apt upgrade kernl`, que no hace nada: ningún repositorio publica Kernl.
- **Una actualización fallida dejaba Kernl sin correr.** El kernel sale antes
  de que el helper cambie nada, y cada falla en el helper (una carpeta que no
  podía mover, msiexec fallando, un aviso de UAC rechazado) simplemente
  terminaba. Ahora cualquier salida vuelve a iniciar Kernl, y registra lo
  que pasó para el próximo arranque.
- **Una actualización que instalaba una versión que no arranca era
  definitiva.** El helper conserva la copia anterior hasta que la versión
  nueva responde en `/api/health`, y la vuelve a poner si no lo hace en
  cinco minutos.
- **El dashboard nunca decía si una actualización había funcionado.**
  Mostraba "restarting, this page will reconnect" y dejaba de escuchar;
  perder contacto a mitad de la descarga también se leía como éxito. Ahora
  espera a que Kernl vuelva y dice "now on vX", o qué salió mal.
- **Otras cuentas de Windows no podían actualizar una instalación MSI.** La
  marca del MSI vivía en el HKCU del usuario que instaló, así que cualquier
  otra cuenta veía una copia descomprimida e intentaba mover Program Files.
  El instalador escribe una marca en HKLM con la carpeta de instalación, y
  una copia bajo Program Files nunca se intercambia.
- **El "éxito, requiere reinicio" (3010) de msiexec contaba como falla.**
- **Instalar un rc y después su build final dejaba dos entradas en Agregar o
  quitar programas**, porque las dos tienen la misma versión de MSI.
- **El helper de Windows confiaba en el `find` y el `tar` que aparecieran
  primero en el PATH.** El find de GNU de Git for Windows terminaba el loop
  de espera de inmediato, así que el intercambio corría con el kernel todavía
  vivo. Las herramientas del sistema se llaman desde System32 con la ruta
  completa, y los movimientos se reintentan mientras Windows mantiene
  bloqueado un archivo recién cerrado.
- **Salir para actualizar se salteaba el apagado propio del kernel** y dejaba
  whisper, ffmpeg y otros procesos hijos reteniendo archivos en la carpeta de
  instalación. Ahora se frenan primero, y el kernel cierra con su apagado
  normal.
- **Una copia portable de Linux podía borrar su propia base de datos al
  actualizarse.** Si se iniciaba desde adentro de la carpeta extraída, Kernl
  guardaba `data/` ahí, y la actualización reemplaza esa carpeta. El tarball
  trae un lanzador `kernl` que guarda los datos en `~/.local/share/kernl`, y
  el actualizador se niega mientras haya datos dentro de la instalación.
- **Cada actualización exitosa dejaba su descarga tirada**, al lado de la
  instalación o en la carpeta temporal. El próximo arranque la borra.
- **Docker ofrecía un botón "Update now" que solo podía negarse.** Ahora
  muestra el comando de rebuild.
- **Una copia portable podía informar la versión de un package.json que no
  tenía nada que ver.** La búsqueda arrancaba tres carpetas arriba, que para
  un tarball bajo `~/apps` es la carpeta home.
- **install.sh en macOS instalaba una segunda copia versionada en cada
  re-ejecución.** Ahora instala `Kernl.app`, igual que el dmg.

- **La actualización desde la app no podía funcionar en Windows, y lo decía
  recién después de negarse.** Una instalación se reconocía porque el código
  en ejecución estaba en un directorio `bin/`, la forma que produce
  `stage-payload.sh` y que traen el bundle de macOS y el tarball de Linux.
  Pero `build-zip.sh` y `build-msi.sh` copian los dos el kernel empaquetado a
  la RAÍZ del paquete, así que una instalación de Windows corre desde
  `C:\Program Files\Kernl` y se clasificaba como "not an installed copy". La
  única plataforma sin un gestor de paquetes detrás era la que nunca podía
  actualizarse.
- **Una instalación MSI ahora la actualiza el instalador de Windows, no
  moviendo su directorio.** Un intercambio bajo Program Files necesita
  permisos que este proceso no tiene, y aun donde funciona deja a Agregar o
  quitar programas anunciando una versión que ya no está en disco. La app
  descarga el MSI nuevo, lo verifica y se lo pasa a `msiexec /i /qb`: un solo
  aviso de UAC, el progreso del propio instalador, y el registro y el
  desinstalador sincronizados. Una copia portable se sigue intercambiando,
  que es lo correcto para un directorio que no es de nadie más.
- **El actualizador pedía nombres de assets que el release no publica.** Los
  armaba a mano: `Kernl-…-windows-x64.zip` contra un
  `kernl-…-windows-x64.zip` publicado. GitHub resuelve los nombres de assets
  sin distinguir mayúsculas, así que la descarga sobrevivía; la búsqueda del
  checksum, una comparación exacta de strings contra SHA256SUMS, no, y la
  actualización fallaba después de transferir 311 MB. Ahora el nombre sale
  de la API de releases, así que lo que se verifica y lo que se descarga son
  el mismo string por construcción.
- **El helper de Windows no podía dormir, así que nunca intercambiaba nada.**
  Usaba `timeout`, que sale de inmediato con "Input redirection is not
  supported" cuando stdin está redirigido, y el helper se lanza con su stdio
  ignorado. El loop de espera quemaba sus sesenta intentos en milisegundos y
  se rendía, y para ese momento el kernel ya había salido: app cerrada, sin
  actualización y sin relanzar.
- **Un primer movimiento fallido podía anidar la instalación nueva dentro de
  la vieja.** El movimiento que aparta la copia anterior no se verificaba, y
  `move` hacia un directorio existente mueve *adentro* de él, así que un
  movimiento denegado dejaba el árbol nuevo dentro de la instalación activa,
  informaba éxito, y borraba un backup que nunca se había hecho.
- **El relanzamiento apuntaba a un directorio.** Correcto para `open` sobre un
  bundle de macOS; en Windows corría `start "" "C:\Program Files\Kernl"`, que
  abre el Explorador, y en Linux intentaba ejecutar una carpeta. Windows
  relanza `start.bat`, el punto de entrada documentado que ya usa el acceso
  directo del menú Inicio, y la copia portable de Linux corre su runtime
  empaquetado contra su kernel empaquetado.
- **La actualización desde la app en Linux devolvía 404.** El tarball
  portable se construía y se subía como artefacto de CI, pero el release solo
  adjuntaba `Kernl-*-macos.tar.gz`, así que el archivo que descarga el
  actualizador nunca se publicaba.

- **Dos clics arrancaban dos actualizaciones.** Nada protegía el camino de
  aplicación, así que un segundo clic (o una segunda pestaña, o un reintento
  después de un timeout) empezaba otra descarga, escribía otro helper y
  armaba otro timer de salida, con los dos helpers compitiendo por mover el
  mismo directorio. El segundo encontraba la instalación ya desaparecida.
- **Una copia portable en otra unidad nunca se podía actualizar.** La
  descarga se preparaba en el directorio temporal del sistema, y `move` en
  Windows no puede mover un *directorio* entre volúmenes: con la app en D: y
  TEMP en C:, el helper esperaba a que el kernel saliera y después fallaba en
  el único paso que importa. Ahora la preparación se hace al lado de la
  instalación, lo que en Linux y macOS además convierte una copia entre
  dispositivos de varios cientos de megas en un rename.
- **Un MSI instalado fuera de Program Files se intercambiaba en vez de
  actualizarse.** `INSTALLDIR` lo puede cambiar el usuario, así que la
  pregunta "¿esta es una instalación de un instalador?" no se puede responder
  por la ruta. Ahora lee el valor del registro que `product.wxs` ya escribe,
  y solo cae a la ruta cuando no se puede leer para nada.
- **Cada intento fallido dejaba la descarga tirada.** Hasta trescientos megas
  por clic, en el directorio temporal, sin nada que alguna vez lo limpiara.
- **Verificar el checksum cargaba todo el archivo en memoria.** El archivo se
  leía de una sola vez para hashearlo: un pico de 311 MB encima de la copia
  que ya estaba en disco. Ahora se hashea por partes.
- **Nada tenía timeout.** Una conexión que se abría y después se quedaba
  callada dejaba la barra de progreso en "downloading" para siempre, sin
  botón de cancelar en ningún lado. Ahora una descarga que no recibe nada
  durante sesenta segundos se abandona y lo avisa, y las llamadas al host de
  releases se rinden a los quince.
- **Un momento sin conexión escondía un release durante seis horas.** El
  chequeo cacheaba las fallas con la misma vida de seis horas que las
  respuestas, así que un solo fetch inestable dejaba la UI callada el resto
  del día, y una UI callada es justo cuando a nadie se le ocurre apretar
  "Check for updates". Ahora una falla se guarda un minuto, y un rate limit
  de GitHub cinco, y se informa como lo que es en vez de como "offline".
- El chequeo de actualizaciones se identifica ante GitHub, que les pide eso a
  los llamadores y permite sesenta requests anónimos por hora por IP.

### Agregado

- Un test que compara los nombres de assets que pide el actualizador contra
  los nombres que publicó un release real. El test anterior comparaba el
  nombre armado a mano contra sí mismo, lo que pasa por más mal que esté ese
  nombre, y es la razón por la que todo lo anterior salió publicado.
- Tests para el chequeo de actualizaciones en sí, que no tenía ninguno a
  pesar de aceptar un fetch inyectable justamente para eso: el orden de
  versiones incluida la regla de prereleases, y qué le puede hacer una falla
  a la caché.

### Cambiado

- **`docs/ARCHITECTURE-MAP.md` ya no existe.** Su contenido ahora abre
  `docs/ARCHITECTURE.md`, que es adonde siempre iba a ir: los dos archivos
  describían el mismo sistema a dos profundidades y cada uno empezaba
  remitiendo al otro. Un link a la ruta vieja ya no va a resolver.
- Los manifiestos del dashboard y del escritorio llevan la versión del kernel
  en vez de quedarse en 0.1.0 mientras el kernel llegaba a 0.3.0, y
  `scripts/release.sh` los sube junto con él, así que un checkout ya no
  parece tres proyectos de tres edades distintas.
## [0.3.0] - 2026-09-08

Todo lo que define a un agente —su prompt, su runtime, sus herramientas, sus
skills, lo que lo despierta— estaba repartido entre un panel soldado al mundo
3D y un segundo panel, medio duplicado, en la página de agentes. Esta versión
lo junta todo en un solo cajón que montan las dos páginas, y después dedica la
mayoría de sus commits a completarlo.

### Agregado

- **El cajón del agente.** Un único panel, sacado del mundo 3D a su propio
  contenedor con su propio store, que también se monta en la página de
  agentes. Su árbol incluye el mandato, el objetivo por defecto, las
  herramientas permitidas, las variables, la apariencia y el runtime, que ahora
  se edita desde el mismo panel en vez de desde una página de configuración a
  tres clics de distancia.
- **Una pestaña de skills por agente** que recomienda, instala y asigna en un
  solo lugar. Las sugerencias se sirven por HTTP desde un núcleo de puntuación
  que se sacó del cron del sugeridor, y las skills del catálogo se puntúan junto
  con las que ya están instaladas, así que el ranking responde "qué debería
  aprender este agente ahora" y no "qué tiene ya".
- **Skills desde la URL de un repo**, que agregás sin salir de la pestaña.
- **Conexiones MCP desde el dashboard**: agregás un servidor, iniciás sesión y
  queda funcionando, sin editar un archivo de configuración ni reiniciar.
- **Actualización desde la app en Linux y Windows**, con progreso. macOS ya la
  tenía.
- **Un diagnóstico de las ejecuciones fallidas del agente**, arriba de todo en
  el panel, con cada falla asociada al control que realmente la arregla.
- **Las cadenas de modelos** se convierten entre la lista del panel y las
  columnas del agente.
- **La capacidad de tool loop** aparece en el estado del proveedor de LLM, así
  un proveedor que no puede manejar un tool loop lo avisa antes de que le
  apuntes un agente.
- **Mirá cómo dibuja la oficina creativa**, desde el cajón del agente.
- **Los builds de macOS salen firmados y notarizados, en el orden correcto.**
  Cada Mach-O anidado se firma antes que el bundle que lo sella, el `.app` se
  notariza y se le hace staple *antes* de entrar en la imagen de disco —así
  abre sin red— y el tarball portable se vuelve a armar a partir del bundle
  firmado en lugar del sin firmar que se había escrito minutos antes. Ahora el
  job falla cuando los seis secretos de Apple están cargados a medias, en vez
  de publicar una app firmada pero sin notarizar que Gatekeeper rechaza igual
  que a una sin firmar. Un release armado sin los secretos sale sin firmar,
  como antes, y lo dice.
- **Soporte del host para renderizado headless**, para el puente con Blender
  que viene como extensión. La imagen del kernel trae las bibliotecas que un
  render necesita sin pantalla —sobre todo libEGL, cuya ausencia mataba un job
  *después* de encolarlo y de armar la escena— y un frame renderizado se puede
  mostrar con `<img src>` a través de `?auth=`, que no puede mandar un header.
  La lista de permitidos sigue abarcando una sola ruta: el listado de jobs de
  al lado sigue rechazando un token en la URL.

### Cambiado

- **El dashboard abre con la sesión iniciada en todas las plataformas.** El
  traspaso del token andaba en una y en las demás te dejaba en una pantalla de
  login para una instancia que acababas de instalar vos mismo.
- **Conexiones, programación y disparadores por evento son una sola sección
  "disparo".** Eran tres lugares para responder una sola pregunta: qué arranca
  a este agente.
- El instalador de Windows incluye los SDK de agentes y de MCP, así que una
  instalación nueva de Windows puede correr un agente sin un toolchain aparte.
- La pestaña de skills se oculta para los agentes de script, que no pueden
  usar skills, y el cajón está traducido.
- El README arranca con la oficina de agentes y un contador de instancias en
  vivo.
- Se fue el panel duplicado de skills del agente.
- **El indicador de "pensando" vive en la etiqueta del propio agente.** Era un
  glifo ⚙️ girando sobre la cabeza del agente: a la distancia de la cámara de
  la oficina, un glifo que rota se ve como una mancha que vibra. Ahora son
  tres puntos que respiran en secuencia dentro de la placa con el nombre, en
  el color de flujo del agente.

### Corregido

- **El botón de actualizar de la tienda no actualizaba.** Informaba éxito.
- **Faltaban todas las herramientas `mcp__kernel__*` en una ejecución de
  `claude_code`.** La API HTTP del kernel es fail-closed y el servidor MCP le
  pegaba sin header Authorization, así que `/mcp` respondía 401 y el servidor
  nunca terminaba de inicializarse, en silencio. El agente arrancaba igual,
  encontraba solo sus herramientas integradas e improvisaba. Ahora presenta el
  token que el proceso ya tiene.
- **Una ejecución fallida dejaba el hilo del chat en silencio.** El panel
  recurría a la fila de la ejecución solo cuando el hilo no tenía ningún
  mensaje del agente, así que a partir de la segunda falla el error
  desaparecía por completo: el operador veía su propio mensaje, ninguna
  respuesta y ningún error. Ahora el motivo se persiste como lo hace el
  ejecutor nativo, y se muestra como una línea que nombra el control que
  realmente lo arregla: si se agotó el presupuesto de pasos, te dice qué
  ajuste lo mueve, en vez de "Reached maximum number of turns (15)".
- **Ninguna etiqueta de evento animada funcionaba.** El ícono nunca llevaba la
  clase de la que cuelgan sus keyframes, y los keyframes se referenciaban con
  un nombre que Svelte ya había reescrito, así que pulse, spin, shake, wobble,
  bounce, sparkle y pop no se habían reproducido ni una vez.
- Los argumentos de tipo array y objeto que un ejecutor había serializado como
  strings se recuperan, en vez de llegarle a la herramienta como
  `"[object Object]"`.
- La detección de re-autenticación de Google matcheaba errores del SDK de
  Claude Code y pedía volver a iniciar sesión sin arreglar nada; ahora matchea
  las firmas de error del propio kernel.
- La coerción de las cadenas de modelos convertía los valores que no eran
  string en `undefined` en lugar de strings, y ahora usa un centinela explícito
  de string vacío.
- El store del cajón: `seed()` desactualizado, rollback de patch por campo,
  campos en vuelo pisados cuando se volvía a sembrar el cajón, escrituras que
  no se conciliaban contra la fila guardada, y un listener de menú que se
  perdía en cada apertura.
- La clasificación del estado de las skills, cómo se muestra el costo
  desconocido y la tokenización de texto con acentos.
- Los controles de la cadena quedan deshabilitados mientras se escribe la
  cadena.

## [0.2.6] - 2026-08-23

### Agregado

- Los repos se asignan a agentes y se muestran en la UI; los entornos de
  oficina pasaron a DevOps.
- Montajes del sandbox de agentes, empaquetado de extensiones y listas en
  markdown.

### Corregido

- El proveedor de OpenAI, el selector de modelos y una compuerta de
  disponibilidad que era demasiado amplia.
- La traducción de subtítulos de Cinema reutiliza las transcripciones en caché
  y llega a nuestro propio puerto.

### Cambiado

- Dejamos de publicar imágenes de contenedor que nadie bajaba.

## [0.2.5] - 2026-08-22

### Agregado

- LM Studio se detecta solo, junto con el modelo que tiene cargado y la
  ventana de contexto real de ese modelo.
- Discover tiene un estante para extensiones y otro para skills.
- Una sección Acerca de en la configuración, con búsqueda de actualizaciones.

### Cambiado

- Los agentes pasan por las puertas, y cada uno lleva una sola etiqueta en la
  oficina.
- Los archivos `SKILL.md` de la comunidad se leen como los escribieron sus
  autores.
- Se prefieren los originales de Archive.org antes que el derivado Theora.

### Corregido

- Un comportamiento de diseño de un proveedor se informaba como una falla.
- El reproductor de música se llama por el nombre del producto.

## [0.2.4] - 2026-08-17

### Corregido

- El build de ffmpeg linkeaba las bibliotecas de Homebrew del runner, no podía
  linkear iconv y tomaba TLS del openssl de Homebrew en vez de SecureTransport,
  lo que generaba binarios que no corrían en una máquina limpia.
- La generación de subtítulos funciona en los paquetes nativos.
- Un módulo puede retirar un driver de agente cuyo upstream ya no existe.

### Cambiado

- Un bundle de whisper recompilado para macOS 13 y 14.
- Se fueron las páginas sueltas de Modelos y Proveedores de IA.

## [0.2.3] - 2026-08-15

### Agregado

- `scripts/release.sh`: la secuencia de release, que hasta ahora vivía en el
  historial del shell.
- Un script `reload:local` para el stack de docker-compose.yml.

### Corregido

- Los originales de Archive.org se reproducen, y ya no se inventan subtítulos
  para películas mudas.
- La ruta de push de Apple Health queda exenta de la compuerta del token
  maestro.
- En macOS, la PTY se toma prestada como la quiere el `script` de BSD.

### Cambiado

- La franja de "más como esto" en el reproductor de Cinema, rediseñada.
- El aviso de actualización salió de la columna de la barra lateral.

## [0.2.2] - 2026-08-14

### Corregido

- `ConfigService` se construía con argumentos que no recibe.
- Los binarios de sharp quedan fijados para cada plataforma en la que
  compilamos.

### Agregado

- El whisper con CUDA se compila cuando se aplica el overlay de GPU.
- El actualizador verifica lo que descarga y ofrece brew como alternativa.

## [0.2.1] - 2026-08-14

### Agregado

- La navegación está traducida en vez de mostrar el inglés del manifiesto, y
  las etiquetas de configuración y de navegación llevan un idioma.
- El kernel avisa cuando pausó un agente y cuando uno está esperando una
  respuesta.
- Cobertura E2E para el grupo de Torrents y los textos en español de TV.

### Corregido

- Una actualización que macOS rechazaría se rechaza primero acá, y se avisa
  antes del primer arranque.
- Todo resultado de una ejecución de agente se informa al circuit breaker;
  algunos no se informaban, así que el breaker nunca se abría.
- La descarga se resuelve a partir del release en vez de a partir de una
  plantilla.
- El binario de plataforma de sharp va en el payload, y los paquetes del
  payload siguen siendo resolubles desde una extensión materializada.
- El pipeline de subtítulos de Cinema apunta a las rutas propias de Cinema.
- El servidor de desarrollo se queda en loopback, igual que el dashboard al
  que reemplaza.

### Cambiado

- El scratchpad de razonamiento se muestra plegado en vez de impreso.
- "Configurar un proveedor" es un botón, no un párrafo.
- Una llamada a herramienta en el chat se puede leer y su resultado está a
  mano.

## [0.2.0] - 2026-08-14

### Seguridad

- **El stack de Docker por defecto ya no corre sin autenticación.**
  `docker-compose.yml` seteaba `KERNEL_ALLOW_UNAUTH=1`, con la justificación de
  que el dashboard se publicaba en 127.0.0.1. Loopback no es una frontera de
  confianza frente a un navegador: sumado a un `Access-Control-Allow-Origin`
  comodín en cada respuesta, cualquier página que el usuario tuviera abierta
  podía leer —y escribir— todo el kernel cross-origin, incluida la superficie
  de herramientas MCP. El inicio rápido ahora corre con el token que el kernel
  genera en el primer arranque.
- **CORS deniega por defecto.** `Access-Control-Allow-Origin` se manda solo
  para un origen listado explícitamente en `CORS_ALLOWED_ORIGINS`; una lista
  vacía significa solo mismo origen, que es lo que necesita el dashboard
  incluido. Antes, una lista vacía significaba `*`, y a un origen que no
  coincidía se le respondía con el primer origen configurado en vez de un
  rechazo.
- **La recuperación de licencias ya no reparte claves de licencia.**
  `GET /api/license/lookup` devolvía el JWT completo de la licencia —la
  credencial de descarga de cada extensión que tiene un cliente— a cualquiera
  que supiera su dirección de email, y su 404 confirmaba qué direcciones eran
  de clientes. Ahora manda la licencia por mail a la dirección registrada y
  responde 202 igual en los dos casos.
- **Torrents se valida en tiempo de ejecución.** La extensión paga salía sin
  ningún chequeo de licencia ni en sus herramientas MCP ni en sus rutas
  `/api/torrents/*`; lo único protegido era la descarga del bundle.
- El token de autenticación que se genera en el primer arranque se le pasa al
  navegador por el fragmento de la URL, que nunca se manda al servidor, en vez
  de por un query string.

### Corregido

- **Los backups copiaban la base equivocada, y lo decían muy contentos.**
  `backup.sh` copiaba el `./data/kernel.db` del repo —casi siempre un resto
  viejo— en vez de la base que está dentro del volumen de Docker, usaba `cp`
  sobre una base en modo WAL abierta por el kernel, y salía con 0 cuando no
  encontraba nada. Ahora hace el snapshot a través de SQLite (`VACUUM INTO`),
  verifica el resultado antes de llamarlo backup y falla con ruido. También
  copia `.kernel-encryption-key`, sin la cual los secretos cifrados de una base
  restaurada no se pueden recuperar.
- **Las restauraciones escribían donde nadie lee.** `restore.sh` copiaba la
  base al `./data` del repo incluso en despliegues con Docker, se salteaba la
  clave de cifrado e informaba "starting fresh" cuando el archivo no tenía
  base. Ahora exige un destino explícito `--docker` / `--native` y rechaza un
  archivo vacío.
- **Las licencias pagas se rechazaban en toda instalación que no fuera
  Docker.** El kernel esperaba un emisor `issuer.mtwkernel.com` mientras que
  las licencias las emite `issuer.lifekernl.com`, y solo `docker-compose.yml`
  seteaba el override, así que las instalaciones rpm, deb, dmg y msi no
  podían activar una clave válida.
- **La firma de código nunca corría, con o sin certificados.** Los pasos de
  firma del workflow de release estaban condicionados con `if: env.X != ''`,
  con `X` definida en el bloque `env:` del mismo paso, que no está al alcance
  de la condición de ese paso. Cada release publicaba artefactos sin firmar e
  informaba éxito.
- El kernel escuchaba en loopback aun con la autenticación activada:
  `loadConfig()` resolvía el bind antes de que el bootstrap generara el token
  de autenticación, y pisaba para siempre un `0.0.0.0` explícito. Ahora la
  decisión se toma donde ya se conoce el token final.
- El primer arranque de una instalación nativa terminaba en un callejón sin
  salida: una pantalla de login que pedía un token que al usuario nunca se le
  había mostrado. Ahora los lanzadores de macOS y Windows lo pasan; el de
  Linux imprime dónde encontrarlo.
- `docs/DEPLOYMENT.md` documentaba el backup de Neo4j contra un nombre de
  volumen que no existe, lo que hace que `docker run -v` cree uno vacío y no
  archive nada, con éxito.

## [0.1.1] - 2026-08-03

### Corregido

- Los paquetes nativos vuelven a servir el dashboard: la SPA preparada vive en
  `dashboard/`, que no coincidía con ninguno de los directorios estáticos
  candidatos, así que cada .deb, .rpm, .dmg y .msi devolvía 500 en `/`
  mientras la API respondía normalmente.
- RPM ya no genera dependencias contra el árbol vendorizado, y saca la
  dependencia de sqlite que bloqueaba los rebuilds en RHEL.
- Publicación de releases: mayúsculas en los artefactos, metadatos de
  licencia, guarda de tags, runner de macOS fijado y un chequeo de CI que
  mantiene los lockfiles de npm sincronizados con `package.json`; un desfasaje
  ahí fue lo que hizo que un release taggeado saliera sin ningún asset.

## [0.1.0] - 2026-07-29

Primera versión pública.

### Agregado

- ~290 herramientas MCP repartidas en más de 60 módulos autocontenidos (tareas,
  CRM, recordatorios, compras, hogar, eventos, finanzas, salud, entrenamiento,
  nutrición, agentes, chat y más)
- Dashboard web (SPA en SvelteKit) con más de 20 vistas
- Notificaciones multicanal (Telegram, Slack, Discord, WhatsApp, Mattermost,
  WebChat)
- Analítica de grafos con Neo4j (opcional) y algoritmos GDS
- Panel Life Intelligence (clima, AQI, luna, monedas, sismos)
- Agentes de IA con programación, disparadores y ciclos de feedback
- Chat cognitivo con memoria episódica y recuperación de contexto
- Sincronización con Google Contacts/Gmail
- Secretos cifrados (AES-256-GCM), autogenerados y persistidos en el primer
  arranque
- Filtro de PII para las llamadas a LLM
- Despliegue con Docker Compose (contenedores separados de frontend/backend)
- Paquetes multiplataforma: rpm, deb, dmg, msi y zip portable
- Pipeline de CI con GitHub Actions

### Seguridad

- Autenticación de la API con `KERNEL_AUTH_TOKEN`, generado y persistido si no
  está seteado
- CORS configurable con `CORS_ALLOWED_ORIGINS`
- Headers de seguridad (X-Content-Type-Options, X-Frame-Options, Referrer-Policy)
- Rate limiting HTTP para llamadas no locales
- Protección contra SSRF en los fetch salientes controlados por el usuario
- Verificación de firma (RS256) de los bundles de extensiones pagas antes de
  instalarlos
