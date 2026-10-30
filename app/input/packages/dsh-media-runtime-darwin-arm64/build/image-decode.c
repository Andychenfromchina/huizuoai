// Full primary-image decoding with Apple's system ImageIO; never an embedded thumbnail.
#include <ImageIO/ImageIO.h>
#include <CoreGraphics/CoreGraphics.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
static size_t put_bytes(void *info, const void *buffer, size_t count) {
  int fd = *(int *)info; size_t done = 0;
  while (done < count) {
    ssize_t n = write(fd, (const char *)buffer + done, count - done);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) break;
    done += (size_t)n;
  }
  return done;
}
int main(int argc, char **argv) {
  if (argc != 3) return 2;
  int status = 3, fd = -1, orientation = 1;
  CFURLRef url = NULL; CGImageSourceRef source = NULL; CGImageRef image = NULL;
  CFDictionaryRef properties = NULL, outputProperties = NULL;
  CFNumberRef upright = NULL; CGDataConsumerRef consumer = NULL; CGImageDestinationRef destination = NULL;
  url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)argv[1], strlen(argv[1]), false);
  if (!url || !(source = CGImageSourceCreateWithURL(url, NULL))) goto done;
  if (CGImageSourceGetStatus(source) != kCGImageStatusComplete) goto done;
  size_t primary = CGImageSourceGetPrimaryImageIndex(source), count = CGImageSourceGetCount(source);
  if (!count || primary >= count) goto done;
  properties = CGImageSourceCopyPropertiesAtIndex(source, primary, NULL);
  CFTypeRef value = properties ? CFDictionaryGetValue(properties, kCGImagePropertyOrientation) : NULL;
  if (value && (CFGetTypeID(value) != CFNumberGetTypeID() ||
      !CFNumberGetValue(value, kCFNumberIntType, &orientation) || orientation < 1 || orientation > 8)) goto done;
  // CreateImageAtIndex decodes the primary item (including its grid), at full resolution.
  image = CGImageSourceCreateImageAtIndex(source, primary, NULL);
  if (!image || !CGImageGetWidth(image) || !CGImageGetHeight(image) ||
      CGImageSourceGetStatusAtIndex(source, primary) != kCGImageStatusComplete) goto done;
  fd = open(argv[2], O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
  if (fd < 0) goto done;
  CGDataConsumerCallbacks callbacks = {put_bytes, NULL};
  consumer = CGDataConsumerCreate(&fd, &callbacks);
  if (!consumer || !(destination = CGImageDestinationCreateWithDataConsumer(consumer, CFSTR("public.png"), 1, NULL))) goto done;
  int one = 1;
  upright = CFNumberCreate(NULL, kCFNumberIntType, &one);
  const void *keys[] = {kCGImagePropertyOrientation}, *values[] = {upright};
  outputProperties = CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  // Keep raw primary pixels and alpha. JS applies the returned orientation exactly once.
  CGImageDestinationAddImage(destination, image, outputProperties);
  if (!CGImageDestinationFinalize(destination) || fsync(fd) != 0) goto done;
  printf("{\"primary\":%zu,\"count\":%zu,\"orientation\":%d,\"width\":%zu,\"height\":%zu}\n",
      primary, count, orientation, CGImageGetWidth(image), CGImageGetHeight(image));
  status = 0;
done:
  if (destination) CFRelease(destination);
  if (consumer) CFRelease(consumer);
  if (outputProperties) CFRelease(outputProperties);
  if (upright) CFRelease(upright);
  if (fd >= 0) { if (close(fd) != 0) status = 3; if (status) unlink(argv[2]); }
  if (image) CGImageRelease(image);
  if (properties) CFRelease(properties);
  if (source) CFRelease(source);
  if (url) CFRelease(url);
  if (status) fputs("IMAGE_DECODE_FAILED\n", stderr);
  return status;
}
