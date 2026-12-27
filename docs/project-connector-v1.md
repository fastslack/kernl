# Conector de proyectos — contrato v1

Un **proyecto** de LifeKernl (un producto o negocio) le cuenta a LifeKernl
quiénes se registraron, cuánto usa cada cliente y quién está en lista de espera. Con eso
las oficinas de Ventas y Marketing trabajan para ese proyecto.

Hay dos caminos, y conviene implementar los dos:

- **Pull:** LifeKernl le pide un snapshot al proyecto cada 6 horas (y cuando el operador toca
  "Probar ahora").
- **Push:** el proyecto le avisa a LifeKernl cada evento en el momento, con un webhook firmado.

El pull reconcilia lo que se haya perdido por webhook (por ejemplo, si LifeKernl estuvo apagado).

## Alcance: solo datos comerciales

El contrato transporta **datos de la institución cliente, conteos agregados y el contacto
del administrador de la cuenta**. Nunca datos clínicos ni personales de terceros: ni
pacientes, ni encuentros con contenido, ni diagnósticos.

LifeKernl valida cada respuesta contra el schema y **descarta todo campo que no esté en este
documento**. Si el proyecto manda de más, ese dato no se guarda. Un snapshot que no cumple el
schema (un campo obligatorio ausente o de otro tipo) se rechaza entero y el error queda
visible en la pantalla Proyectos.

## Configuración en LifeKernl

En **Proyectos → (proyecto) → Conector**:

| Campo | Qué es |
|---|---|
| URL del snapshot | Base del endpoint del proyecto, por ejemplo `https://api.tu-producto.com/kernl/v1` |
| Token | Bearer token que el proyecto acepta en el pull. LifeKernl lo guarda cifrado |
| Webhook | URL y secreto que LifeKernl genera para el push (botón "Mostrar secreto") |

La URL pública del webhook se arma con `KERNEL_PUBLIC_URL`. Si LifeKernl corre detrás de un
túnel, esa variable tiene que apuntar al túnel.

**Sin dirección pública** (LifeKernl en una máquina propia, sin túnel), el webhook no sirve: nada
puede llegarle. En ese caso el proyecto expone los mismos eventos en `GET {url}/events` y LifeKernl
los busca (ver «Pull de eventos»). Todas las conexiones salen de LifeKernl.

## Pull: `GET {url}/snapshot?since=<iso8601>`

Headers que manda LifeKernl:

```
Authorization: Bearer <token>
Accept: application/json
```

`since` es el momento del último pull exitoso (`1970-01-01T00:00:00Z` la primera vez). El
proyecto puede devolver solo lo que cambió desde entonces o todo: LifeKernl hace upsert.

Respuesta `200`:

```json
{
  "version": "v1",
  "generated_at": "2026-10-04T12:00:00Z",
  "institutions": [
    {
      "id": "inst_123",
      "name": "Clínica Sur",
      "country": "AR",
      "plan": "free",
      "created_at": "2026-09-01T10:00:00Z",
      "last_active_at": "2026-10-03T18:20:00Z",
      "usage": { "users": 3, "practitioners": 2, "encounters_30d": 120, "appointments_30d": 300 },
      "admin": { "name": "Ana Pérez", "email": "ana@clinicasur.com.ar", "phone": "+54 11 5555 0000" }
    }
  ],
  "waitlist": [
    { "name": "Beto Gómez", "email": "beto@consultorio.ar", "institution": "Consultorio X", "created_at": "2026-10-01T09:00:00Z" }
  ]
}
```

### `institutions[]`

| Campo | Tipo | Obligatorio |
|---|---|---|
| `id` | string | sí — id estable del cliente en el proyecto |
| `name` | string | sí |
| `country` | string (ISO 3166-1 alpha-2) | sí |
| `plan` | string | sí — por ejemplo `free`, `pro` |
| `created_at` | string ISO 8601 | sí |
| `last_active_at` | string ISO 8601 o `null` | no |
| `usage.users` | entero ≥ 0 | sí |
| `usage.practitioners` | entero ≥ 0 | sí |
| `usage.encounters_30d` | entero ≥ 0 | sí — cantidad, no contenido |
| `usage.appointments_30d` | entero ≥ 0 | sí |
| `admin.name` | string | sí |
| `admin.email` | string | sí |
| `admin.phone` | string | no |

### `waitlist[]`

| Campo | Tipo | Obligatorio |
|---|---|---|
| `name` | string | sí |
| `email` | string | sí — identifica la entrada |
| `institution` | string | no |
| `created_at` | string ISO 8601 | sí |

Con cada pull, el administrador de cada institución y cada entrada de la waitlist quedan
como **leads del proyecto** en el CRM de LifeKernl (`lead_source` `signup` o `waitlist`), una
sola vez por email.

Errores: cualquier respuesta que no sea `2xx`, o que tarde más de 30 segundos, se registra
como error del conector y se reintenta en el próximo ciclo.

## Push: webhooks

```
POST {KERNEL_PUBLIC_URL}/api/projects/webhook/{slug}
Content-Type: application/json
X-Kernl-Signature: sha256=<hex>
```

La firma es el HMAC-SHA256 del **body crudo, tal cual se envía**, con el secreto del
webhook. No se firma un objeto re-serializado: cualquier diferencia de espacios u orden
invalida la firma.

Ejemplo en Node:

```js
import { createHmac } from "node:crypto";

const body = JSON.stringify(event);
const signature = "sha256=" + createHmac("sha256", process.env.LIFEKERNL_WEBHOOK_SECRET).update(body).digest("hex");
await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Kernl-Signature": signature }, body });
```

Forma del evento:

```json
{ "event_id": "evt_01H…", "type": "waitlist.joined", "occurred_at": "2026-10-04T12:00:00Z", "data": { … } }
```

| `type` | `data` |
|---|---|
| `institution.created` | una institución, con la misma forma que en el snapshot |
| `waitlist.joined` | una entrada de waitlist, con la misma forma que en el snapshot |
| `usage.threshold` | `{ "institution_id": string, "metric": string, "value": number }` — el proyecto decide qué umbral cuenta |
| `plan.changed` | `{ "institution_id": string, "from": string, "to": string }` |

`event_id` tiene que ser único por evento. LifeKernl procesa cada `event_id` una sola vez y
responde `200` a los repetidos, así que reintentar es seguro.

Respuestas:

| Código | Significado |
|---|---|
| `200` | Recibido (o repetido) |
| `400` | JSON inválido, `type` desconocido o `data` fuera de schema — no reintentar sin corregir |
| `401` | Firma ausente o incorrecta |
| `404` | No existe un proyecto con ese slug |

Cada evento aceptado dispara `project:<type>` dentro de LifeKernl, con el proyecto
identificado. Las oficinas que atienden ese proyecto pueden reaccionar: por ejemplo,
Ventas califica al nuevo inscripto de la waitlist y deja un borrador de seguimiento para
que el operador lo apruebe.

## Pull de eventos: `GET {url}/events?since=<iso8601>`

La alternativa al webhook para un LifeKernl sin dirección pública. El proyecto guarda cada evento
(misma forma que el webhook) en vez de mandarlo, y LifeKernl lo pide cada 15 minutos con el mismo
`Authorization: Bearer <token>` del snapshot. No hay firma: autentica el token.

```json
{ "events": [ { "event_id": "evt_01H…", "type": "user.signed_up", "occurred_at": "2026-10-16T12:00:00Z", "data": { … } } ],
  "next_since": "2026-10-16T12:00:00Z" }
```

- `since` es exclusivo o inclusivo, da igual: LifeKernl deduplica por `event_id`.
- Devolver los eventos en orden de `occurred_at` (o del momento en que se guardaron), con un
  límite razonable por página (500). `next_since` es el cursor de la siguiente llamada; si falta,
  LifeKernl usa el `occurred_at` más nuevo que recibió.
- Un evento fuera de schema se descarta y el resto se procesa.
- Un `404` significa «este proyecto no expone eventos por pull»: no es un error.
- La carga histórica sale sola: la primera llamada pide `since=1970-01-01T00:00:00Z`.

## Eventos de embudo (v2, aditivo)

Para medir el crecimiento (Growth Engine), el proyecto entrega el recorrido de cada usuario,
por el webhook firmado o por el pull de eventos. Los tipos v1 no cambian.

| `type` | `data` |
|---|---|
| `user.signed_up` | `{ user_ref, at, source?, medium?, campaign?, content?, specialty?, province?, role?, ref_code? }` |
| `user.email_verified` | `{ user_ref, at }` |
| `user.profile_completed` | `{ user_ref, at, specialty?, province? }` |
| `professional.verified` | `{ user_ref, at }` |
| `user.activated` | `{ user_ref, at, rule }` |
| `user.churned` | `{ user_ref, at, reason? }` |
| `referral.invited` | `{ user_ref, at, invitee_ref, channel? }` — `user_ref` es quien invita |
| `referral.accepted` | `{ user_ref, at, inviter_ref }` — `user_ref` es el invitado que se registró |
| `referral.qualified` | `{ user_ref, at, inviter_ref, invitee_ref }` — el invitado cumplió la condición del programa; `user_ref` es quien invita |

- `user_ref` es un id opaco y estable (un hash o uuid), **nunca** email ni nombre.
- En `user.signed_up` también se aceptan `utm_source`, `utm_medium`, `utm_campaign` y `utm_content`
  tal como vienen del formulario: se leen como `source`, `medium`, `campaign` y `content` cuando
  esos faltan. `ref_code` es el código de invitación con el que llegó el registro.
- Cualquier campo fuera de la tabla se descarta antes de guardar: si el proyecto manda
  de más (email, nombre, datos clínicos), LifeKernl no lo almacena.
- `user.activated` lo calcula el proyecto con su propia regla (`rule`); por ejemplo:
  primer documento creado dentro de los 7 días del registro.
- LifeKernl guarda cada evento como registro `funnel_event` del proyecto (deduplicado por
  `event_id`) y emite `project:<type>`.
- La carga histórica usa este mismo contrato: el proyecto arma los eventos pasados y los
  manda por el webhook, o los deja disponibles en `/events` desde el principio.
