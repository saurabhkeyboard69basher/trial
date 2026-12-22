FROM node:20-alpine

WORKDIR /app
COPY . .

EXPOSE 8085
ENV PORT=8085
ENV HOST=0.0.0.0

CMD ["node", "server.js"]
