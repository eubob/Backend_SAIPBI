# API do SAIPBI (Node.js + Express + Sequelize)
FROM node:24-alpine

WORKDIR /app

# sequelize-cli (devDependency) é necessário em tempo de execução para as migrations
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force

COPY . .
RUN chmod +x docker-entrypoint.sh

ENV NODE_ENV=production \
    PORT=3000

EXPOSE 3000

USER node

ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["node", "server.js"]
