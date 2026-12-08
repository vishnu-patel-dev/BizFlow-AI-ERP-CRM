// 404 handler - place after all routes
export const notFound = (req, res, next) => {
  const error = new Error(`Route not found - ${req.originalUrl}`);
  res.status(404);
  next(error);
};

// Central error handler - place last, after notFound
// (Express requires exactly 4 params to recognize error-handling middleware)
export const errorHandler = (err, req, res, _next) => {
  let statusCode = res.statusCode === 200 ? err.statusCode || err.status || 500 : res.statusCode;
  let message = err.message || "Server Error";

  // Mongoose bad ObjectId
  if (err.name === "CastError" && err.kind === "ObjectId") {
    statusCode = 404;
    message = "Resource not found";
  }

  // Mongoose validation error
  if (err.name === "ValidationError") {
    statusCode = 400;
    message = Object.values(err.errors)
      .map((val) => val.message)
      .join(", ");
  }

  // Mongoose duplicate key error
  if (err.code === 11000) {
    statusCode = 400;
    const field = Object.keys(err.keyValue || {})[0];
    message = `${field ? field.charAt(0).toUpperCase() + field.slice(1) : "Field"} already exists`;
  }

  res.status(statusCode).json({
    success: false,
    message,
    code: typeof err.code === "string" ? err.code : undefined,
    retryAfterSeconds: Number.isFinite(err.retryAfterSeconds) ? err.retryAfterSeconds : undefined,
    // Stack traces reveal file paths and internals: only in explicit local development.
    stack: process.env.NODE_ENV === "development" ? err.stack : undefined,
  });
};
