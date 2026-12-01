# Guía de Atomiq Studio

Atomiq Studio es un cliente para MariaDB, MySQL, PostgreSQL, SQL Server, SQLite y DuckDB. Con él ves y editas tablas en una cuadrícula, escribes y ejecutas SQL, cambias la estructura y comparas esquemas y datos. Cada cambio que haces en la cuadrícula queda pendiente y luego se guarda en una sola transacción: todo o nada. Esta guía recorre primero la ventana y después lo que harás más a menudo.

La interfaz está en inglés; por eso los nombres de botones y menús aparecen aquí tal como los ves en el programa.

## La ventana

- **La barra superior** muestra la conexión de la pestaña en la que estás y, en los servidores, su base de datos. A la derecha están el cambio de tema y los ajustes.
- **El explorador de la izquierda** lista tus conexiones y, bajo cada una abierta, sus bases de datos, esquemas, tablas, vistas y lo demás. `Ctrl+B` lo muestra y lo oculta; arrastra su borde para ensancharlo.
- **El centro** contiene las pestañas: tablas, consultas, diagramas, comparaciones y vistas de servidor. `Ctrl+Tab` pasa a la siguiente y `Ctrl+W` cierra una. Las pestañas abiertas vuelven la próxima vez que inicies el programa.
- **La paleta de comandos** (`Ctrl+P`) encuentra cualquier tabla o vista escribiendo parte de su nombre. Empieza con `>`, o pulsa `Ctrl+Mayús+P`, para buscar un comando.

## Conexiones

Pulsa `Ctrl+N`, o **+** encima del explorador, para crear una conexión. Elige el motor y rellena servidor, puerto, usuario y contraseña, o pega una dirección completa como `postgres://usuario@host:5432/tienda` en el campo del servidor. **Probar** prueba la conexión sin guardarla.

- **Las contraseñas** se guardan en el Administrador de credenciales de Windows, no en un archivo. Deja la contraseña vacía para que se te pida cada vez.
- **Cifrado**: *Preferir* usa TLS si el servidor lo ofrece, *Exigir* lo exige y *Verificar* además comprueba el certificado del servidor. Los archivos de certificado (una CA, o un certificado de cliente y su clave) van en la misma sección.
- **Túnel SSH**: llega a un servidor que solo es visible desde otra máquina. Inicia sesión con contraseña, con un archivo de clave o con las claves de tu **Agente SSH** (OpenSSH Authentication Agent o Pageant, el que esté en marcha). Un **Host de salto** (`usuario@host:puerto`, como `-J` en OpenSSH) se atraviesa primero, con el mismo inicio de sesión. La primera vez, Atomiq Studio muestra la huella de cada host y la recuerda en `known_hosts`.
- **SQL Server** puede iniciar sesión con tu cuenta de Windows, y también **MariaDB** si el servidor lo permite.
- **Instancias con nombre de SQL Server**: escribe el servidor como `host\INSTANCIA`, por ejemplo `sql01\SQLEXPRESS`, y deja el puerto vacío. Atomiq Studio pregunta a SQL Server Browser el puerto de la instancia cada vez que se conecta, así que sigue funcionando aunque el puerto cambie. Un puerto que escribas tiene prioridad; a través de un túnel SSH tienes que escribirlo.
- Las conexiones de **solo lectura** rechazan todo lo que cambiaría datos o estructura.
- **Color y grupo**: un color marca la conexión allí donde aparece, para no confundir un servidor de producción. Los grupos reúnen conexiones en carpetas dentro del explorador.

**Importar conexiones** (en la paleta, o el botón encima del explorador) lee DBeaver, HeidiSQL y `pgpass`, con sus carpetas, túneles y contraseñas guardadas.

Si la red se corta, la siguiente instrucción vuelve a conectar sola. Una pestaña de consulta que tenía una transacción abierta te avisa, porque esa transacción se ha perdido.

## Archivos SQLite y DuckDB

Una conexión SQLite o DuckDB es un archivo. Elige uno existente, o un nombre nuevo para crearlo. En el Explorador de Windows, haz clic derecho en un archivo `.db`, `.sqlite`, `.sqlite3`, `.db3`, `.duckdb` o `.ddb` y elige **Open with Atomiq Studio** (en Windows 11, dentro de *Mostrar más opciones*). El tipo de archivo se reconoce por sus primeros bytes, así que un archivo DuckDB llamado `.db` se abre igualmente como DuckDB. Un archivo que ya tiene conexión se abre con ella; si no, se añade una conexión con el nombre del archivo. Si Atomiq Studio ya está abierto, el archivo se abre en esa ventana.

## El explorador

Haz clic en una conexión para conectarte y en su flecha para plegarla. Bajo una base de datos o un esquema encontrarás sus tablas y vistas, y después funciones, procedimientos, disparadores, secuencias, tipos y eventos. Al abrir uno de ellos ves su definición como SQL que puedes cambiar y ejecutar.

Escribe en **Filtrar tablas** para acotar el árbol; `↓` pasa del filtro al árbol y `Esc` lo vacía. Haz clic derecho sobre cualquier elemento para ver lo que puedes hacer: abrir sus datos, su estructura o su DDL, empezar una consulta, copiar su nombre, renombrarlo, duplicarlo, vaciarlo o borrarlo, hacer mantenimiento, compararlo o dibujar un diagrama ER.

## Ver una tabla

Al abrir una tabla verás sus filas página a página; la barra de estado indica qué filas ves, cuántas hay y cuánto tardó. **Estructura** muestra las columnas, los índices y las claves foráneas, y **DDL** la instrucción que crea la tabla.

- **Ordenar**: haz clic en el encabezado de una columna; `Mayús`+clic añade una segunda columna al orden.
- **Filtrar**: escribe una condición en el cuadro **WHERE**, como `total > 100 AND status = 'paid'`, y pulsa `Intro`. Las fichas de filtro de debajo construyen lo mismo sin escribir.
- **Páginas**: las flechas de abajo a la derecha. **Ajustes → Filas por página** fija cuántas filas tiene una página.
- **Seguir una clave foránea**: una celda que apunta a otra tabla tiene una flechita; al pulsarla se abre la fila a la que apunta.
- **Ver un valor**: `Mayús+Intro` abre el panel de valor con el texto completo, el JSON ordenado, los binarios en hexadecimal o una fecha.
- **Copiar**: `Ctrl+C` copia la celda, o las filas seleccionadas como texto separado por tabulaciones. Haz clic derecho en una fila para copiarla como JSON, Markdown o instrucciones `INSERT`.

## Editar datos

Los cambios quedan pendientes, no se guardan al momento. Haz doble clic en una celda, pulsa `F2` o `Intro`, o empieza a escribir. `Intro` conserva el valor y baja, `Tab` va a la derecha y `Esc` descarta la edición. Las celdas cambiadas se vuelven naranjas; las filas nuevas llevan un `+` en el margen y las que se van a borrar aparecen tachadas.

- **Añadir una fila** con **Añadir fila** encima de la cuadrícula.
- **Borrar filas**: selecciónalas en el margen (`Mayús` y `Ctrl` amplían la selección) y pulsa `Supr`.
- **NULL**: clic derecho en una celda y *Poner a NULL*.

Cuando termines, **Confirmar** (`Ctrl+S`) guarda todos los cambios en una transacción. Si uno falla, no se guarda ninguno y verás cuál y por qué. **Revisar SQL** muestra las instrucciones antes de ejecutarlas y **Descartar** olvida los cambios. Una fila se localiza por su clave primaria, o por una clave única sin NULL. Si no hay ninguna, SQLite, PostgreSQL y DuckDB usan su identificador interno de fila, y MariaDB, MySQL y SQL Server reconocen la fila por todos sus valores. Las vistas, y las tablas de conexiones de solo lectura, no se pueden editar.

## Ejecutar consultas

`Ctrl+T` abre una pestaña de consulta en la conexión y la base de datos actuales. El editor colorea el SQL en el dialecto de tu motor y propone tablas, columnas y palabras clave mientras escribes (`Ctrl+Espacio` pide sugerencias).

- `Ctrl+Intro` ejecuta la instrucción donde está el cursor, o la selección.
- `Ctrl+Mayús+Intro` o `F5` ejecuta todo lo de la pestaña, una instrucción tras otra.
- `Mayús+Alt+F` da formato al SQL.
- **Explicar** (`Ctrl+Mayús+E`) muestra cómo ejecutará el servidor la instrucción, como un plan desplegable. **Analizar** (`Ctrl+Mayús+Alt+E`) la ejecuta para medirla; las instrucciones que cambian datos se ejecutan dentro de una transacción que se deshace.

Cada instrucción que devuelve filas tiene su pestaña de resultado; **Mensajes** lista lo que hizo cada instrucción y cuánto tardó. Una consulta devuelve como mucho 1.000 filas, salvo que lo subas en **Ajustes → Datos**; un resultado recortado lo indica con un `+` tras su número de filas. **Detener** cancela una instrucción en curso.

Las instrucciones que borran, vacían o cambian filas sin `WHERE` preguntan antes de ejecutarse. `BEGIN` en una pestaña de consulta deja abierta su transacción, y la barra de herramientas muestra entonces **Confirmar** y **Revertir**.

Los resultados se pueden copiar, exportar o mostrar como **gráfico** (barras, líneas o dispersión), que se guarda como SVG o PNG. `Ctrl+O` abre un archivo `.sql` y `Ctrl+S` guarda la pestaña en uno. **Historial** (`Ctrl+H`) lista las instrucciones que has ejecutado, para volver a lanzarlas.

## Cambiar la estructura

**Estructura** en una tabla, o **Nueva tabla** en la paleta o en el menú del explorador, abre el diseñador de tablas: columnas con sus tipos, valores por defecto y NULL, índices y claves foráneas. **Revisar** muestra el SQL que se ejecutará, y al guardar se ejecuta en una transacción si el motor lo permite. Los menús del explorador también crean, renombran y borran bases de datos, esquemas, tablas y vistas, duplican una tabla (con o sin sus filas), vacían una y hacen mantenimiento como `ANALYZE` o `VACUUM`.

**Resumen del servidor** (en el menú de una conexión a servidor) muestra sus bases de datos con su tamaño, las sesiones en curso (y puede terminar una), los usuarios y roles con sus permisos, y la configuración del servidor.

## Comparar esquemas y datos

**Comparar esquema…** (en una base de datos o un esquema, o en la paleta) compara dos esquemas o bases de datos, en el mismo servidor o en dos. Elige el origen y el destino y pulsa **Comparar**: la lista muestra cada tabla, vista, rutina, disparador, secuencia y tipo que se crearía, cambiaría o borraría, y el script que iguala el destino al origen. Desmarca lo que quieras dejar como está. **Abrir en una pestaña de consulta** lleva el script a un editor para leerlo y ejecutarlo. Léelo antes: una tabla o columna borrada se lleva sus datos.

**Comparar datos…** (en una tabla) compara las filas de dos tablas, emparejadas por su clave primaria o por una clave única que elijas. Las filas se comparan como datos, así que `1.50` y `1.5`, o el mismo JSON en otro orden, son iguales. El script inserta, actualiza y borra lo necesario para que las filas del destino coincidan.

## Diagramas ER

**Diagrama ER** (en un esquema, o en la paleta) dibuja las tablas de un esquema y las claves foráneas entre ellas, colocadas automáticamente. Arrastra las tablas para ordenarlas, usa la rueda para hacer zoom y guarda el diagrama como SVG o PNG.

## Exportar e importar

**Exportar** (en una tabla o en un resultado) escribe filas en CSV, TSV, JSON o instrucciones SQL `INSERT`; en una tabla, todas o solo las que deja pasar el filtro. **Importar** lee un archivo CSV o TSV en una tabla: elige el separador, si la primera línea tiene nombres de columna y si las celdas vacías son NULL, y luego a qué columna de la tabla va cada columna del archivo.

## Ajustes y actualizaciones

`Ctrl+,` abre los ajustes: el tema (Graphite, oscuro, o Porcelain, claro), el tamaño de letra del editor, si el formato escribe las palabras clave en mayúsculas, las filas por página, el máximo de filas de una consulta y si las bases de datos y esquemas del sistema aparecen en el explorador.

La interfaz está en español, inglés, alemán o francés. Sigue el idioma de Windows salvo que elijas otro en **Ajustes → Idioma**; el cambio se ve al volver a abrir el programa, y **Reiniciar ahora** lo hace al momento.

Las copias instaladas buscan una versión nueva cada vez que se abren. Si la hay, una ventana lo dice y muestra las novedades: **Actualizar ahora** la instala y reinicia el programa, **Más tarde** vuelve a preguntar en el próximo inicio y **Omitir esta versión** no pregunta hasta la siguiente. Marca **No preguntar al abrir**, o desactiva *Preguntar por actualizaciones al abrir* en los ajustes, para ver solo un aviso breve. **Ajustes → Actualizaciones** busca al momento y también instala. Solo se instalan versiones firmadas con la clave del proyecto.

## Atajos de teclado

`Mayús+F1` los muestra todos en el programa. Los que más usarás:

| Tecla | Qué hace |
| --- | --- |
| `Ctrl+P` | Ir a una tabla o vista |
| `Ctrl+Mayús+P` | Buscar un comando |
| `Ctrl+N` | Nueva conexión |
| `Ctrl+T` | Nueva consulta |
| `Ctrl+Intro` | Ejecutar la instrucción del cursor |
| `Ctrl+Mayús+Intro`, `F5` | Ejecutar todo lo de la pestaña |
| `Ctrl+S` | Guardar los cambios pendientes, o la consulta en un archivo |
| `F5` | Recargar una tabla |
| `F2`, `Intro` | Editar la celda |
| `Mayús+Intro` | Ver el valor completo |
| `Supr` | Marcar las filas seleccionadas para borrarlas |
| `Ctrl+W` | Cerrar la pestaña |
| `Ctrl+B` | Mostrar u ocultar el explorador |
| `F1` | Esta guía |
