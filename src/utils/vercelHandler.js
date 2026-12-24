export function createInitializationGate(initialize, onFailure = () => {}) {
  let initializationPromise;

  return async function getInitialization() {
    if (!initializationPromise) {
      initializationPromise = Promise.resolve()
        .then(initialize)
        .catch((error) => {
          initializationPromise = undefined;
          onFailure(error);
          throw error;
        });
    }

    return initializationPromise;
  };
}

export function createVercelHandler({ app, initialize, logFailure }) {
  const getInitialization = createInitializationGate(initialize, logFailure);

  return async function vercelHandler(req, res) {
    const requestPath = String(req.url || "").split("?", 1)[0];
    if (requestPath === "/api/health") {
      return app(req, res);
    }

    try {
      await getInitialization();
    } catch {
      const payload = JSON.stringify({
        success: false,
        message: "Server is starting or the database is unreachable.",
      });
      res.statusCode = 503;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(payload);
      return undefined;
    }

    return app(req, res);
  };
}
