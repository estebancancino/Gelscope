# Gelscope · Solicitud de información y materiales al Laboratorio de Geomicrobiología (UFRO)

Fecha de emisión: ____ / ____ / 2026 · Solicitado por: ______________________ · Responsable en el laboratorio: ______________________
Fecha deseada de respuesta: ____ / ____ / 2026

## Para qué lo pedimos

Gelscope ya funciona de punta a punta: importa la foto del gel, detecta carriles y bandas, calcula pesos moleculares si hay un marcador válido, permite revisar y corregir, y exporta PDF, CSV y PNG. Lo probamos con tres fotos reales (13 carriles en cada una, sin respaldo de referencia).

**Lo que no podemos hacer sin el laboratorio** es comprobar que los resultados son correctos: los criterios del SRS (concordancia ≥ 90 %, error de conteo ≤ 1 banda por carril, error de peso ≤ 15 %) están **sin validar**, y el marcador de peso que trae el programa es un ejemplo («NO REAL»), por lo que hoy los pesos moleculares no significan nada.

Prioridad: **A** = imprescindible para usar los pesos y empezar el piloto · **B** = imprescindible para validar la calidad · **C** = conveniente.

---

## 1. Marcadores de peso molecular (prioridad A)

Una ficha por cada marcador que el laboratorio use (por ejemplo, uno para fragmentos pequeños y otro para grandes).

| Dato | Respuesta |
|---|---|
| Nombre comercial y fabricante | |
| Referencia o catálogo (y lote, si se registra) | |
| Unidad: pares de bases (**bp**) o kilodaltons (**kDa**) | |
| Tipo de gel y concentración (agarosa 1 %, poliacrilamida 12 %, …) | |
| Tinción (bromuro de etidio, SYBR, azul de Coomassie, …) | |
| Carril donde suele cargarse (1.º, último, otro) | |
| ¿Se carga siempre el mismo marcador o varía según el gel? | |

**Tamaños de cada banda del marcador**, de mayor a menor, **tal como los publica el fabricante** (no estimados a ojo):

| N.º | Tamaño | Unidad | ¿Banda de referencia más intensa? (sí/no) |
|---|---|---|---|
| 1 | | | |
| 2 | | | |
| 3 | | | |
| … | | | |

- **Para qué:** el programa ajusta una recta (peso en escala logarítmica contra posición) con estas bandas y de ahí calcula el peso de las demás. Sin la lista correcta no hay pesos válidos.
- **Entrega:** esta tabla completa, o la hoja técnica del fabricante en PDF.

## 2. Conjunto de validación: imágenes con la respuesta del experto (prioridad B)

Un grupo de fotos reales ya interpretadas por los analistas del laboratorio, que usaremos para medir cuánto coincide el programa con el criterio experto.

**Qué enviar**
- **Cantidad sugerida:** al menos 30 imágenes (idealmente 50). Si es más fácil, empezar con 10 y ampliar.
- **Variedad:** que representen el trabajo real, incluyendo los casos difíciles:
  - [ ] geles limpios y bien resueltos
  - [ ] bandas muy intensas o saturadas
  - [ ] bandas muy tenues
  - [ ] estelas o arrastre en los carriles
  - [ ] geles inclinados o con carriles desiguales
  - [ ] carriles vacíos o con muy poca muestra
  - [ ] distintas cámaras, transiluminadores o fechas
  - [ ] distinto número de pocillos (peines de 10, 12, 15, …)
- **Formato:** el archivo **original** de la cámara, sin recomprimir ni recortar. Preferimos TIFF de 16 bits; también sirven PNG y JPEG.
- **Cantidad de archivos y tamaño:** indicar el tamaño típico y el máximo (ver sección 4).

**Qué debe acompañar a cada imagen** (una fila por banda; usar la plantilla `docs/plantilla_validacion.csv`):
- código de la imagen o de la muestra, número de carriles y tipo de cada carril (marcador, control, muestra, vacío);
- para cada carril, cuántas bandas hay y en qué posición aproximada;
- el **peso molecular que asignó el analista** a cada banda (con su unidad);
- las bandas **dudosas** (que el analista no sabe si son bandas reales) marcadas como tales.

**Idealmente:** que **dos analistas** interpreten de forma independiente las mismas imágenes. Esto nos dice cuánto difieren los propios analistas entre sí (el SRS lo identifica como parte del problema) y fija un techo razonable de exactitud para el programa.

- **Para qué:** medir RNF-CAL-01, 02 y 03 y calibrar los umbrales de «banda dudosa». Sin esto no se puede afirmar exactitud.
- **Entrega:** carpeta con las imágenes + el CSV de la plantilla. Si es muy pesada, un enlace de descarga.

## 3. Criterios de aceptación (prioridad B) — DP-04

Los umbrales del SRS son propuestas de ingeniería. Pedimos que el laboratorio los **confirme o corrija**:

| Criterio | Propuesta actual | ¿De acuerdo? / valor del laboratorio |
|---|---|---|
| Coincidencia con el experto en presencia/ausencia de bandas | ≥ 90 % | |
| Error de conteo de bandas por carril | ≤ 1 banda (promedio) | |
| Error del peso molecular (con marcador válido) | ≤ 15 % (mediana) | |
| ¿Es aceptable un margen distinto según el tamaño de la banda? | no distingue | |
| ¿Cuántas bandas «dudosas» por gel son tolerables para revisar a mano? | sin definir | |
| ¿Se prefiere que el programa marque más bandas dudosas (más revisión) o menos (más riesgo)? | sin definir | |

## 4. Imágenes y rendimiento (prioridad C) — DP-03

| Pregunta | Respuesta |
|---|---|
| Tamaño típico y máximo real de los archivos (MB) y resolución en píxeles | |
| ¿La cámara guarda TIFF, JPEG u otro formato? ¿16 bits o 8 bits? | |
| ¿Cuántos geles se analizan en un día normal? | |
| Tiempo máximo aceptable para obtener el resultado de una imagen | (propuesta: 60 s para imágenes de hasta 25 MB) |
| Conexión a internet disponible en el equipo del analista (Mbps aproximados) | |

## 5. Autorizaciones y datos (prioridad A)

- [ ] **Autorización por escrito** para usar las imágenes entregadas en la validación de Gelscope.
- [ ] ¿Se autoriza, además, **ajustar el modelo** con esas imágenes (entrenamiento fuera del servidor)? Sí / No. Solo se haría con permiso escrito; las imágenes **no** se usan para entrenar por defecto.
- [ ] ¿Las imágenes o los nombres de muestra contienen datos sensibles (muestras de terreno protegidas, convenios, datos de terceros)? Si es así, indicar qué debe anonimizarse.
- [ ] Persona que autoriza y cargo: ______________________

**Qué hace el sistema con las imágenes (para informar la decisión):** se envían al servidor de análisis solo durante el procesamiento, se eliminan a lo más a la hora, y no se usan para entrenar. El historial queda en el equipo del analista.

## 6. Operación del piloto (prioridad A)

| Pregunta | Respuesta |
|---|---|
| Analistas que participarán en el piloto (nombre y cargo) | |
| Sistema operativo y versión de cada equipo (Windows 10 u 11) | |
| ¿Se puede instalar software sin ayuda de TI? El instalador **no está firmado**, y algunas políticas de seguridad (SmartScreen, Device Guard) lo bloquean | |
| Contacto de TI para permitir el instalador | |
| Dónde estará el servidor de análisis (VPS de la universidad, servidor del laboratorio, equipo local) | |
| Dominio o dirección y quién administra el DNS y el certificado HTTPS | |
| Restricción de acceso al servidor (por IP, VPN, red interna): el sistema **no tiene autenticación** | |
| Carpeta de exportación habitual y dónde guardar los respaldos (DP-05) | |
| Periodicidad deseada de respaldo del historial | |
| ¿El CSV se abre en Excel configurado en español de Chile? (separador `;` y coma decimal) | |

## 7. Conocimiento del laboratorio (prioridad C)

- ¿Qué carriles llevan **controles** (positivo/negativo) y cómo se disponen habitualmente?
- ¿Hay geles con **más de un marcador** o con marcador en dos carriles?
- Casos en que el laboratorio **no** debe confiar en el resultado automático (por ejemplo, geles con estela intensa).
- Documentos internos del procedimiento actual de interpretación (para alinear criterios).
- ¿Hay otros formatos de salida o campos que el laboratorio necesite en el informe (campos adicionales de la muestra, firma, logotipo)?

---

## Resumen: lista de entrega

| # | Entregable | Prioridad | Formato | Entregado |
|---|---|---|---|---|
| 1 | Ficha(s) de marcador(es) con la lista de tamaños | A | tabla de la sección 1 o PDF del fabricante | ☐ |
| 2 | Autorización escrita (validación y, si corresponde, ajuste) | A | documento firmado | ☐ |
| 3 | Datos del piloto: analistas, equipos, servidor y red | A | sección 6 | ☐ |
| 4 | Imágenes originales representativas | B | TIFF/PNG/JPEG originales | ☐ |
| 5 | Interpretación de los analistas por imagen | B | `docs/plantilla_validacion.csv` | ☐ |
| 6 | Confirmación de los umbrales de aceptación | B | sección 3 | ☐ |
| 7 | Tamaños reales de imagen y tiempos deseados | C | sección 4 | ☐ |
| 8 | Conocimiento del laboratorio y casos difíciles | C | sección 7 | ☐ |

## Qué recibirá el laboratorio a cambio

- Un **informe de validación** con la concordancia, el error de conteo y el error de peso medidos contra su criterio, y los casos donde el programa falla.
- El programa configurado con **su marcador real** y sus umbrales aprobados.
- La lista de limitaciones conocidas (por ejemplo, el modelo actual puede omitir bandas muy saturadas o fundir las bandas muy juntas de una escalera).

Contacto del equipo técnico: ______________________
