# syntax=docker/dockerfile:1

# Stage 1: compile the TypeScript into dist/
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
# tsc does not copy .sql files, so put the migrations next to the compiled migrate script
RUN cp -r src/db/migrations dist/db/migrations

# Stage 2: install production dependencies only
FROM node:26-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Stage 3: the runtime image, with no compiler and no dev tools
FROM node:26-slim AS runtime
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]