FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server ./server
COPY music ./music
COPY index.html server.js ./
ENV HOST=0.0.0.0 PORT=8787 RAVOX_GAME=index.html RAVOX_RTC=0 REGION=SG
USER node
EXPOSE 8787
CMD ["node", "server.js"]
