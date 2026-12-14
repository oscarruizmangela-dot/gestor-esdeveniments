# Gestor d'esdeveniments

Aplicació web per planificar els esdeveniments de l'any i controlar l'estoc de marxandatge.

- **Calendari** amb vista anual, de mes i de setmana, i **llistat** per anys.
- **Fitxa d'esdeveniment**: descripció, patrocini, preu (sense IVA), mides de l'estand, dies i horaris, invitacions i altres dades.
- **Tasques** amb responsable, data límit, estat (pendent, en curs, feta), ordre per arrossegament i semàfor de venciment.
- **Documentació** per esdeveniment: fitxers (fins a 15 MB) i enllaços.
- **Estoc de marxandatge** per magatzem: reserves per esdeveniment, tancament amb retorn a qualsevol magatzem, entrades, traspassos, ajustos, estoc de seguretat i alertes.
- **Avisos per correu** d'assignació, data límit propera, tasques vençudes i alertes d'estoc (si es configura SMTP).
- **Usuaris administradors** amb inici de sessió.

Stack: Node.js (Express) + PostgreSQL. El client és una sola pàgina a `public/index.html`.

## Desplegament a Render

1. A [Render](https://dashboard.render.com), **New › Blueprint** i tria aquest repositori. Render llegeix `render.yaml` i crea el servei web i la base de dades Postgres.
2. Omple les variables que et demana:
   - `ADMIN_EMAIL` i `ADMIN_PASSWORD`: el primer usuari administrador (només es fa servir si encara no n'hi ha cap).
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`: opcionals, per enviar els correus automàticament. Sense aquestes variables, els avisos es preparen a l'apartat Avisos per enviar-los a mà.
3. Quan acabi el desplegament, l'app és a `https://gestor-esdeveniments.onrender.com` (o el nom que Render li assigni).

Notes del pla gratuït de Render: el servei s'adorm després de 15 minuts sense visites (la primera càrrega pot trigar uns 50 segons) i els correus programats només es revisen mentre està despert; la base de dades gratuïta caduca als 30 dies si no es passa a un pla de pagament.

## Execució local

```bash
npm install
DATABASE_URL=postgresql://usuari:clau@localhost:5432/gestor \
ADMIN_EMAIL=admin@exemple.cat ADMIN_PASSWORD=una-clau-llarga \
SESSION_SECRET=un-secret npm start
```

Variables opcionals: `PORT` (3000), `APP_TZ` (Europe/Madrid), `MAX_FILE_MB` (15), `PGSSL=1` per connectar a Postgres amb SSL, `SMTP_SECURE=1` per a SMTP amb SSL directe (port 465).
