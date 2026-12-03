# Clinic Notify dashboard: production image (static files served by nginx, as a non-root user, on port 8080)
#   docker build -t clinic-notify-web --build-arg VITE_API_URL=https://api.example.com/api/v1 frontend
#   docker run -e API_ORIGIN=https://api.example.com -p 8080:8080 clinic-notify-web
# VITE_API_URL is compiled into the JavaScript, so each environment needs its own build.
# API_ORIGIN goes into the Content-Security-Policy header when the container starts.

# ---- Build ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_API_URL
ARG VITE_IDLE_TIMEOUT_MINUTES=15
ARG VITE_DEMO_MODE=false
RUN test -n "$VITE_API_URL" || (echo "Set --build-arg VITE_API_URL=https://<api host>/api/v1" && exit 1)
RUN npm run build

# ---- Serve ----
FROM nginxinc/nginx-unprivileged:1.27-alpine
# The image fills ${API_ORIGIN} in templates at startup (envsubst) and writes them to conf.d
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
