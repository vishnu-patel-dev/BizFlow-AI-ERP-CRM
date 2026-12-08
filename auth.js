import jwt from "jsonwebtoken";
import User from "../models/User.js";
import asyncHandler from "./asyncHandler.js";

// Verifies the JWT on the request and attaches the user to req.user
export const protect = asyncHandler(async (req, res, next) => {
  let token;

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.split(" ")[1];
  }

  if (!token) {
    res.status(401);
    throw new Error("Not authorized, no token provided");
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    res.status(401);
    throw new Error("Not authorized, token invalid or expired");
  }

  const user = await User.findById(decoded.id);

  if (!user) {
    res.status(401);
    throw new Error("Not authorized, user no longer exists");
  }
  if (user.status !== "active") {
    res.status(403);
    throw new Error("This account has been deactivated");
  }
  if (user.emailVerified === false) {
    res.status(403);
    throw new Error("Account verification is required before accessing protected resources");
  }

  // A password reset invalidates every token issued before it, so a stolen
  // session stops working once the real owner resets their password.
  if (user.passwordChangedAt && decoded.iat * 1000 + 1000 < user.passwordChangedAt.getTime()) {
    res.status(401);
    throw new Error("Password was changed. Please log in again.");
  }

  req.user = user;
  next();
});

// Restricts a route to specific roles, e.g. authorize("super_admin", "business_owner")
export const authorize = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    res.status(403);
    throw new Error(`Role "${req.user?.role}" is not permitted to access this resource`);
  }
  next();
};
