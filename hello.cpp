#include <iostream>

int main()
{

	long long start_ns = 1000000;
	long long end_ns = 1500000;
	std::cout << (end_ns - start_ns) / 1000.0 << " us\n";
	return 0;
}
