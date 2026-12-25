FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# Адрес панели на поддомене: /admin основного сайта уводит туда.
ARG VITE_ADMIN_ORIGIN=
ENV VITE_ADMIN_ORIGIN=$VITE_ADMIN_ORIGIN
RUN npm run build

FROM nginx:alpine
COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
# Ошибка в настройках должна валить сборку, а не сайт. Имени backend при сборке нет — подменяем адресом.
RUN sed 's#http://backend:#http://127.0.0.1:#' /etc/nginx/conf.d/default.conf > /tmp/site.conf \
  && printf 'events {}\nhttp { include /etc/nginx/mime.types; include /tmp/site.conf; }\n' > /tmp/check.conf \
  && nginx -t -c /tmp/check.conf && rm /tmp/site.conf /tmp/check.conf
EXPOSE 80
